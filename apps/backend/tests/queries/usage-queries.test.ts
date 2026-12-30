import '../../src/env';

import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { getBuiltInModelPrices } from '../../src/agents/model-prices';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getChatCost,
	getMessagesUsage,
	getMessagesUsageByUser,
	getOrgActiveUserCount,
	getTotalUsage,
	getUsedProviders,
	hasRecentOrgMessages,
} from '../../src/queries/usage.queries';
import {
	getUserPreferences,
	mutateUserPreferences,
	updateUserPreferences,
} from '../../src/queries/user-preference.queries';
import type { SavedUsagePeriod, StoredUserPreferences, UsagePeriodRange } from '../../src/types/usage';
import { usagePeriodRangeSchema } from '../../src/types/usage';
import { formatDate } from '../../src/utils/date';

const mocks = vi.hoisted(() => ({
	getAllProjectLlmConfigs: vi.fn(async () => []),
	getProjectDeclaredModels: vi.fn(async () => []),
	getProjectLlmConfigs: vi.fn(async () => []),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

vi.mock('../../src/queries/project-llm-config.queries', () => ({
	getAllProjectLlmConfigs: mocks.getAllProjectLlmConfigs,
	getProjectLlmConfigs: mocks.getProjectLlmConfigs,
}));

vi.mock('../../src/utils/llm', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/utils/llm')>()),
	getProjectDeclaredModels: mocks.getProjectDeclaredModels,
}));

const PROJECT_ID = 'usage-project';
const OTHER_PROJECT_ID = 'usage-project-other';
const ORG_ID = 'usage-org';
const OTHER_ORG_ID = 'usage-org-other';
const DISABLED_MODEL_PROJECT_ID = 'usage-project-disabled-model';
const USER_ID = 'usage-user';
const OTHER_USER_ID = 'usage-user-other';
const CHAT_ID = 'usage-chat';
const OTHER_USER_CHAT_ID = 'usage-chat-other-user';
const TEST_RUN_CHAT_ID = 'usage-chat-test-run';

describe('usage query results', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: USER_ID, name: 'Usage User', email: 'usage@example.com' },
			{ id: OTHER_USER_ID, name: 'Other Usage User', email: 'other-usage@example.com' },
		]);
		await db.insert(s.organization).values([
			{ id: ORG_ID, name: 'Usage Org', slug: ORG_ID },
			{ id: OTHER_ORG_ID, name: 'Other Usage Org', slug: OTHER_ORG_ID },
		]);
		await db.insert(s.orgMember).values([
			{ orgId: ORG_ID, userId: USER_ID, role: 'user' },
			{ orgId: OTHER_ORG_ID, userId: USER_ID, role: 'user' },
		]);
		await db.insert(s.project).values([
			{ id: PROJECT_ID, orgId: ORG_ID, name: 'Usage Project', type: 'local', path: '/tmp/usage-project' },
			{
				id: OTHER_PROJECT_ID,
				orgId: OTHER_ORG_ID,
				name: 'Other Usage Project',
				type: 'local',
				path: '/tmp/usage-project-other',
			},
		]);
		await db.insert(s.chat).values([
			{ id: CHAT_ID, projectId: PROJECT_ID, userId: USER_ID },
			{ id: OTHER_USER_CHAT_ID, projectId: PROJECT_ID, userId: OTHER_USER_ID },
			{ id: TEST_RUN_CHAT_ID, projectId: PROJECT_ID, userId: USER_ID },
		]);
	});

	beforeEach(async () => {
		mocks.getAllProjectLlmConfigs.mockResolvedValue([]);
		mocks.getProjectDeclaredModels.mockResolvedValue([]);
		mocks.getProjectLlmConfigs.mockResolvedValue([]);
		await db.delete(s.userPreference);
		await db.delete(s.llmInference);
		await db.delete(s.chatMessage);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	afterAll(() => {
		db.$client.close();
	});

	it.each([
		{ role: 'user', source: 'web', sentAt: '2026-11-30T10:00:00Z', expected: true },
		{ role: 'user', source: 'slack', sentAt: '2026-12-29T10:00:00Z', expected: true },
		{ role: 'user', source: 'mcp', sentAt: '2026-12-29T10:00:00Z', expected: true },
		{ role: 'user', source: 'web', sentAt: '2026-11-30T09:59:59.999Z', expected: false },
		{ role: 'user', source: 'web', sentAt: '2026-12-30T10:00:00.001Z', expected: false },
		{ role: 'assistant', source: 'web', sentAt: '2026-12-29T10:00:00Z', expected: false },
		{ role: 'user', source: 'automation', sentAt: '2026-12-29T10:00:00Z', expected: false },
		{ role: 'user', source: 'test', sentAt: '2026-12-29T10:00:00Z', expected: false },
		{ role: 'user', source: null, sentAt: '2026-12-29T10:00:00Z', expected: false },
	] as const)(
		'reports recent org activity as $expected for $source $role at $sentAt',
		async ({ role, source, sentAt, expected }) => {
			const now = new Date('2026-12-30T10:00:00Z');
			await db.insert(s.chatMessage).values({ chatId: CHAT_ID, role, source, createdAt: new Date(sentAt) });

			await expect(hasRecentOrgMessages(ORG_ID, now)).resolves.toBe(expected);
			await expect(hasRecentOrgMessages(OTHER_ORG_ID, now)).resolves.toBe(false);
		},
	);

	it('keeps the existing org usage count separate from the workspace activity check', async () => {
		await db.insert(s.chatMessage).values([
			{ chatId: CHAT_ID, role: 'user', source: 'automation' },
			{ chatId: CHAT_ID, role: 'user', source: 'test' },
			{ chatId: OTHER_USER_CHAT_ID, role: 'assistant', source: 'web' },
		]);

		await expect(getOrgActiveUserCount(ORG_ID, { value: 30, unit: 'day' })).resolves.toBe(1);
		await expect(hasRecentOrgMessages(ORG_ID)).resolves.toBe(false);
	});

	it('returns total usage aggregates as numbers', async () => {
		await db.insert(s.chatMessage).values([
			{ id: 'total-1', chatId: CHAT_ID, role: 'user' },
			{ id: 'total-2', chatId: CHAT_ID, role: 'user' },
		]);

		await expect(getTotalUsage(PROJECT_ID, { period: { value: 15, unit: 'day' } })).resolves.toEqual({
			totalMessages: 2,
			uniqueUsers: 1,
		});
	});

	it.each([
		[{ value: 24, unit: 'hour' }, 24],
		[{ value: 15, unit: 'day' }, 15],
		[{ value: 30, unit: 'day' }, 30],
		[{ value: 6, unit: 'month' }, 6],
	] satisfies [UsagePeriodRange, number][])(
		'returns one data point per period within the natural granularity cap',
		async (period, expectedLength) => {
			await expect(getMessagesUsage(PROJECT_ID, { period })).resolves.toHaveLength(expectedLength);
		},
	);

	it('uses the same calendar boundary for totals and chart data', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-09-03T10:00:00Z'));
		const period = { value: 15, unit: 'day' as const };

		await db.insert(s.chatMessage).values([
			{
				id: 'outside-calendar-range',
				chatId: CHAT_ID,
				role: 'user',
				createdAt: new Date('2026-08-19T12:00:00Z'),
			},
			{
				id: 'inside-calendar-range',
				chatId: CHAT_ID,
				role: 'user',
				createdAt: new Date('2026-08-20T12:00:00Z'),
			},
		]);

		const [records, total] = await Promise.all([
			getMessagesUsage(PROJECT_ID, { period }),
			getTotalUsage(PROJECT_ID, { period }),
		]);

		expect(records[0]?.date).toBe('2026-08-20');
		expect(records.reduce((sum, record) => sum + record.messageCount, 0)).toBe(1);
		expect(total.totalMessages).toBe(1);
	});

	it('stores period preferences independently for each user and project', async () => {
		const usagePeriod = { mode: '6m' as const };
		const savedUsagePeriods = [{ id: 'year', days: 365, granularity: 'month' as const }];
		const projectPreferences = { usagePeriod, savedUsagePeriods };

		await updateUserPreferences(USER_ID, {
			projectPreferences: {
				[PROJECT_ID]: projectPreferences,
			},
		});

		await expect(getUserPreferences(USER_ID)).resolves.toEqual({
			projectPreferences: {
				[PROJECT_ID]: projectPreferences,
			},
		});
		await expect(getUserPreferences(OTHER_USER_ID)).resolves.toEqual({});
		expect((await getUserPreferences(USER_ID)).projectPreferences?.[OTHER_PROJECT_ID]).toBeUndefined();
	});

	it('serializes concurrent project preference transforms', async () => {
		await updateUserPreferences(USER_ID, { toolCallDensity: 'detailed' });
		await Promise.all([
			mutateUserPreferences(USER_ID, appendSavedUsagePeriod({ id: 'first', days: 30, granularity: 'day' })),
			mutateUserPreferences(USER_ID, appendSavedUsagePeriod({ id: 'second', days: 365, granularity: 'month' })),
		]);

		const preferences = await getUserPreferences(USER_ID);
		expect(preferences.toolCallDensity).toBe('detailed');
		expect(preferences.projectPreferences?.[PROJECT_ID]?.savedUsagePeriods).toHaveLength(2);
		expect(preferences.projectPreferences?.[PROJECT_ID]?.savedUsagePeriods).toEqual(
			expect.arrayContaining([
				{ id: 'first', days: 30, granularity: 'day' },
				{ id: 'second', days: 365, granularity: 'month' },
			]),
		);
	});

	it('accepts positive period values without a maximum', () => {
		expect(usagePeriodRangeSchema.safeParse({ value: 24, unit: 'hour' }).success).toBe(true);
		expect(usagePeriodRangeSchema.safeParse({ value: 5000, unit: 'day' }).success).toBe(true);
		expect(usagePeriodRangeSchema.safeParse({ value: 1000, unit: 'month' }).success).toBe(true);
		expect(usagePeriodRangeSchema.safeParse({ value: 0, unit: 'day' }).success).toBe(false);
		expect(usagePeriodRangeSchema.safeParse({ value: 1.5, unit: 'day' }).success).toBe(false);
	});

	it('uses an explicit chart granularity', async () => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-09-03T10:00:00Z'));

		await expect(
			getMessagesUsage(PROJECT_ID, {
				period: { value: 365, unit: 'day' },
				granularity: 'month',
			}),
		).resolves.toHaveLength(13);
	});

	it('counts messages by source, including the editor panels, automations, context recommendations and tests', async () => {
		const sources = [
			'web',
			'automationEditor',
			'contextEditor',
			'automation',
			'slack',
			'teams',
			'telegram',
			'mattermost',
			'discord',
			'whatsapp',
			'admin',
			'mcp',
			'contextRecommendations',
			'test',
		] as const;
		const now = new Date();
		await db.insert(s.chatMessage).values(
			sources.map((source, index) => ({
				id: `source-${index}`,
				chatId: CHAT_ID,
				role: 'user' as const,
				source,
				createdAt: now,
			})),
		);

		const records = await getMessagesUsage(PROJECT_ID, {
			period: { value: 15, unit: 'day' },
			sources: [...sources],
		});
		const record = records.find((item) => item.date === formatDate(now, 'day'));

		expect(record).toMatchObject({
			messageCount: 14,
			webMessageCount: 1,
			automationEditorMessageCount: 1,
			contextEditorMessageCount: 1,
			automationMessageCount: 1,
			slackMessageCount: 1,
			teamsMessageCount: 1,
			telegramMessageCount: 1,
			mattermostMessageCount: 1,
			discordMessageCount: 1,
			whatsappMessageCount: 1,
			adminMessageCount: 1,
			mcpMessageCount: 1,
			contextRecommendationsMessageCount: 1,
			testMessageCount: 1,
		});
	});

	it.each([
		{ sources: undefined, webMessageCount: 1, testMessageCount: 0, totalTokens: 10 },
		{ sources: ['test' as const], webMessageCount: 0, testMessageCount: 1, totalTokens: 300 },
	])(
		'hides test runs unless the test source is selected (sources: $sources)',
		async ({ sources, webMessageCount, testMessageCount, totalTokens }) => {
			const now = new Date();
			const earlier = new Date(now.getTime() - 1_000);
			await db.insert(s.chatMessage).values([
				{ id: 'hidden-web-user', chatId: CHAT_ID, role: 'user', source: 'web', createdAt: earlier },
				{ id: 'hidden-web-assistant', chatId: CHAT_ID, role: 'assistant', totalTokens: 10, createdAt: now },
				{ id: 'hidden-test-user', chatId: TEST_RUN_CHAT_ID, role: 'user', source: 'test', createdAt: earlier },
				{
					id: 'hidden-test-assistant',
					chatId: TEST_RUN_CHAT_ID,
					role: 'assistant',
					totalTokens: 200,
					createdAt: now,
				},
			]);
			await db.insert(s.llmInference).values({
				id: 'hidden-test-inference',
				projectId: PROJECT_ID,
				userId: USER_ID,
				chatId: TEST_RUN_CHAT_ID,
				type: 'compaction',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				totalTokens: 100,
				createdAt: now,
			});
			const filter = { period: { value: 15, unit: 'day' as const }, sources };

			const records = await getMessagesUsage(PROJECT_ID, filter);
			const usersRecords = await getMessagesUsageByUser(PROJECT_ID, filter);

			expect(records.find((item) => item.date === formatDate(now, 'day'))).toMatchObject({
				messageCount: 1,
				webMessageCount,
				testMessageCount,
				totalTokens,
			});
			expect(usersRecords.find((item) => item.date === formatDate(now, 'day'))?.users).toEqual([
				expect.objectContaining({ messageCount: 1, totalTokens }),
			]);
			await expect(getTotalUsage(PROJECT_ID, filter)).resolves.toEqual({
				totalMessages: 1,
				uniqueUsers: 1,
			});
		},
	);

	it('unions auxiliary inference usage with message usage across dates', async () => {
		const now = new Date();
		const previousDay = new Date(now);
		previousDay.setUTCDate(previousDay.getUTCDate() - 1);

		await db.insert(s.chatMessage).values([
			{
				id: 'union-user',
				chatId: CHAT_ID,
				role: 'user',
				source: 'web',
				createdAt: new Date(now.getTime() - 1_000),
			},
			{
				id: 'union-assistant',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				inputNoCacheTokens: 100,
				inputCacheReadTokens: 10,
				outputTotalTokens: 50,
				totalTokens: 160,
				createdAt: now,
			},
		]);
		await db.insert(s.llmInference).values([
			{
				id: 'union-inference-current',
				projectId: PROJECT_ID,
				userId: USER_ID,
				chatId: CHAT_ID,
				type: 'title_generation',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				inputNoCacheTokens: 30,
				inputCacheReadTokens: 10,
				outputTotalTokens: 10,
				totalTokens: 50,
				createdAt: now,
			},
			{
				id: 'union-inference-previous',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'compaction',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				inputNoCacheTokens: 40,
				outputTotalTokens: 5,
				totalTokens: 45,
				createdAt: previousDay,
			},
		]);

		const records = await getMessagesUsage(PROJECT_ID, { period: { value: 15, unit: 'day' } });

		expect(records.find((item) => item.date === formatDate(now, 'day'))).toMatchObject({
			messageCount: 1,
			webMessageCount: 1,
			inputNoCacheTokens: 130,
			inputCacheReadTokens: 20,
			outputTotalTokens: 60,
			totalTokens: 210,
		});
		expect(records.find((item) => item.date === formatDate(previousDay, 'day'))).toMatchObject({
			messageCount: 0,
			inputNoCacheTokens: 40,
			outputTotalTokens: 5,
			totalTokens: 45,
		});
	});

	it('filters primary and secondary usage by the exact credential without changing unfiltered totals', async () => {
		const now = new Date();
		const at = (offsetMs: number) => new Date(now.getTime() - 60_000 + offsetMs);
		await db.insert(s.chatMessage).values([
			{ id: 'question-a', chatId: CHAT_ID, role: 'user', createdAt: at(0) },
			{
				id: 'credential-a-message',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				llmConfigId: 'credential-a',
				totalTokens: 100,
				createdAt: at(1),
			},
			{ id: 'question-b', chatId: CHAT_ID, role: 'user', createdAt: at(2) },
			{
				id: 'credential-b-message',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				llmConfigId: 'credential-b',
				totalTokens: 200,
				createdAt: at(3),
			},
		]);
		await db.insert(s.llmInference).values([
			{
				id: 'credential-a-inference',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'compaction',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				llmConfigId: 'credential-a',
				totalTokens: 10,
				createdAt: now,
			},
			{
				id: 'legacy-inference',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'compaction',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				totalTokens: 5,
				createdAt: now,
			},
		]);
		const period = { value: 15, unit: 'day' as const };

		const [filtered, unfiltered, filteredTotal] = await Promise.all([
			getMessagesUsage(PROJECT_ID, { period, llmConfigIds: ['credential-a'] }),
			getMessagesUsage(PROJECT_ID, { period }),
			getTotalUsage(PROJECT_ID, { period, llmConfigIds: ['credential-a'] }),
		]);

		expect(filtered.reduce((sum, record) => sum + record.totalTokens, 0)).toBe(110);
		expect(filtered.reduce((sum, record) => sum + record.messageCount, 0)).toBe(1);
		expect(filteredTotal.totalMessages).toBe(1);
		expect(unfiltered.reduce((sum, record) => sum + record.totalTokens, 0)).toBe(315);
		expect(unfiltered.reduce((sum, record) => sum + record.messageCount, 0)).toBe(2);
	});

	it('prices the same provider model by credential', async () => {
		const configs = [
			{
				id: 'credential-a',
				name: 'Client A',
				provider: 'openai',
				credentialSource: 'database',
				enabledModels: ['custom-priced-model'],
				customModels: [{ id: 'custom-priced-model', costPerM: { inputNoCache: 1 } }],
				baseUrl: null,
			},
			{
				id: 'credential-b',
				name: 'Client B',
				provider: 'openai',
				credentialSource: 'database',
				enabledModels: ['custom-priced-model'],
				customModels: [{ id: 'custom-priced-model', costPerM: { inputNoCache: 2 } }],
				baseUrl: null,
			},
		];
		mocks.getAllProjectLlmConfigs.mockResolvedValue(configs);
		mocks.getProjectLlmConfigs.mockResolvedValue(configs);
		await db.insert(s.chatMessage).values([
			{
				id: 'priced-by-a',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'custom-priced-model',
				llmConfigId: 'credential-a',
				inputNoCacheTokens: 1_000_000,
			},
			{
				id: 'priced-by-b',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'custom-priced-model',
				llmConfigId: 'credential-b',
				inputNoCacheTokens: 1_000_000,
			},
		]);
		const period = { value: 15, unit: 'day' as const };

		const [clientA, all] = await Promise.all([
			getMessagesUsage(PROJECT_ID, { period, llmConfigIds: ['credential-a'] }),
			getMessagesUsage(PROJECT_ID, { period }),
		]);

		expect(clientA.reduce((sum, record) => sum + record.totalCost, 0)).toBeCloseTo(1);
		expect(all.reduce((sum, record) => sum + record.totalCost, 0)).toBeCloseTo(3);
	});

	it('keeps legacy and disabled credential prices in historical usage', async () => {
		mocks.getAllProjectLlmConfigs.mockResolvedValue([
			{
				id: 'disabled-credential',
				name: 'Disabled',
				provider: 'openai',
				credentialSource: 'database',
				enabledModels: ['gpt-4o', 'custom-priced-model'],
				customModels: [
					{ id: 'gpt-4o', costPerM: { inputNoCache: 7 } },
					{ id: 'custom-priced-model', costPerM: { inputNoCache: 2 } },
				],
				baseUrl: null,
				disabledAt: new Date(),
			},
		]);
		await db.insert(s.chatMessage).values([
			{
				id: 'legacy-built-in-price',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'gpt-4o',
				inputNoCacheTokens: 1_000_000,
			},
			{
				id: 'disabled-credential-price',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'custom-priced-model',
				llmConfigId: 'disabled-credential',
				inputNoCacheTokens: 1_000_000,
			},
		]);
		await db.insert(s.llmInference).values({
			id: 'legacy-custom-price',
			projectId: PROJECT_ID,
			userId: USER_ID,
			type: 'compaction',
			llmProvider: 'openai',
			llmModelId: 'custom-priced-model',
			inputNoCacheTokens: 1_000_000,
		});

		const usage = await getMessagesUsage(PROJECT_ID, { period: { value: 15, unit: 'day' } });

		expect(usage.reduce((sum, record) => sum + record.totalCost, 0)).toBeCloseTo(11);
	});

	it('keeps active YAML prices alongside retained credential prices', async () => {
		mocks.getAllProjectLlmConfigs.mockResolvedValue([
			{
				id: 'disabled-credential',
				name: 'Disabled',
				provider: 'openai',
				credentialSource: 'database',
				enabledModels: ['custom-priced-model'],
				customModels: [{ id: 'custom-priced-model', costPerM: { inputNoCache: 2 } }],
				baseUrl: null,
				disabledAt: new Date(),
			},
		]);
		mocks.getProjectDeclaredModels.mockResolvedValue([
			{
				provider: 'openai',
				models: [{ id: 'yaml-priced-model', costPerM: { inputNoCache: 3 } }],
			},
		]);
		await db.insert(s.chatMessage).values([
			{
				id: 'active-yaml-price',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'yaml-priced-model',
				inputNoCacheTokens: 1_000_000,
			},
			{
				id: 'retained-credential-price',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'openai',
				llmModelId: 'custom-priced-model',
				llmConfigId: 'disabled-credential',
				inputNoCacheTokens: 1_000_000,
			},
		]);

		const usage = await getMessagesUsage(PROJECT_ID, { period: { value: 15, unit: 'day' } });

		expect(usage.reduce((sum, record) => sum + record.totalCost, 0)).toBeCloseTo(5);
	});

	it('prices a built-in model run on a credential outside its picker, across many credentials', async () => {
		const period = { value: 15, unit: 'day' as const };
		await getMessagesUsage(PROJECT_ID, { period });
		mocks.getAllProjectLlmConfigs.mockResolvedValue(
			Array.from({ length: 50 }, (_, index) => ({
				id: `retained-credential-${index}`,
				name: `Retained ${index}`,
				provider: 'openai',
				credentialSource: 'database',
				enabledModels: [],
				customModels: [],
				baseUrl: null,
				disabledAt: new Date(),
			})),
		);
		await db.insert(s.chatMessage).values({
			id: 'many-retained-credentials',
			chatId: CHAT_ID,
			role: 'assistant',
			llmProvider: 'openai',
			llmModelId: 'gpt-4o',
			llmConfigId: 'retained-credential-49',
			inputNoCacheTokens: 1_000_000,
		});
		const builtInPrice = getBuiltInModelPrices('openai', 'gpt-4o')?.inputNoCache;

		const usage = await getMessagesUsage(PROJECT_ID, { period });

		expect(usage).toHaveLength(15);
		expect(builtInPrice).toBeGreaterThan(0);
		expect(usage.reduce((sum, record) => sum + record.totalCost, 0)).toBeCloseTo(builtInPrice ?? 0);
	});

	it('breaks down messages, tokens and cost per user for every date', async () => {
		const now = new Date();
		const previousDay = new Date(now);
		previousDay.setUTCDate(previousDay.getUTCDate() - 1);

		await db.insert(s.chatMessage).values([
			{ id: 'by-user-1', chatId: CHAT_ID, role: 'user', source: 'web', createdAt: now },
			{ id: 'by-user-2', chatId: CHAT_ID, role: 'user', source: 'slack', createdAt: now },
			{
				id: 'by-user-assistant',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'anthropic',
				llmModelId: 'claude-haiku-4-5',
				inputNoCacheTokens: 1_000_000,
				outputTotalTokens: 1_000_000,
				totalTokens: 2_000_000,
				createdAt: now,
			},
			{ id: 'by-other-user-1', chatId: OTHER_USER_CHAT_ID, role: 'user', source: 'web', createdAt: now },
			{ id: 'by-other-user-previous', chatId: OTHER_USER_CHAT_ID, role: 'user', createdAt: previousDay },
		]);
		await db.insert(s.llmInference).values({
			id: 'by-other-user-inference',
			projectId: PROJECT_ID,
			userId: OTHER_USER_ID,
			chatId: OTHER_USER_CHAT_ID,
			type: 'title_generation',
			llmProvider: 'openai',
			llmModelId: 'gpt-4o',
			inputNoCacheTokens: 30,
			totalTokens: 30,
			createdAt: now,
		});

		const records = await getMessagesUsageByUser(PROJECT_ID, { period: { value: 15, unit: 'day' } });

		expect(records).toHaveLength(15);
		expect(records.every((record) => Array.isArray(record.users))).toBe(true);

		const today = records.find((record) => record.date === formatDate(now, 'day'));
		const usageUser = today?.users.find((user) => user.userName === 'Usage User');
		const otherUser = today?.users.find((user) => user.userName === 'Other Usage User');
		expect(today?.users).toHaveLength(2);
		expect(usageUser).toMatchObject({ messageCount: 2, totalTokens: 2_000_000 });
		expect(usageUser?.totalCost).toBeCloseTo(6);
		expect(otherUser).toMatchObject({ messageCount: 1, totalTokens: 30 });

		expect(records.find((record) => record.date === formatDate(previousDay, 'day'))?.users).toEqual([
			{ userName: 'Other Usage User', messageCount: 1, totalTokens: 0, totalCost: 0 },
		]);
	});

	it('prices an unlisted Bedrock geo id the project enables from its twin', async () => {
		mocks.getProjectLlmConfigs.mockResolvedValue([
			{
				provider: 'bedrock',
				enabledModels: ['apac.anthropic.claude-sonnet-5-5'],
				customModels: [],
				baseUrl: null,
			},
		]);
		await db.insert(s.chatMessage).values({
			id: 'geo-twin-assistant',
			chatId: CHAT_ID,
			role: 'assistant',
			llmProvider: 'bedrock',
			llmModelId: 'apac.anthropic.claude-sonnet-5-5',
			inputNoCacheTokens: 1_000_000,
			totalTokens: 1_000_000,
		});
		const twinPrice = getBuiltInModelPrices('bedrock', 'us.anthropic.claude-sonnet-5-5')?.inputNoCache;

		const records = await getMessagesUsageByUser(PROJECT_ID, { period: { value: 1, unit: 'day' } });

		expect(twinPrice).toBeGreaterThan(0);
		expect(records.at(-1)?.users[0]?.totalCost).toBeCloseTo(twinPrice ?? 0);
	});

	it('keeps the cost of a model the project used before disabling it', async () => {
		await db.insert(s.project).values({
			id: DISABLED_MODEL_PROJECT_ID,
			name: 'Disabled Model Project',
			type: 'local',
			path: '/tmp/usage-project-disabled-model',
		});
		await db
			.insert(s.chat)
			.values({ id: 'disabled-model-chat', projectId: DISABLED_MODEL_PROJECT_ID, userId: USER_ID });
		await db.insert(s.chatMessage).values({
			id: 'disabled-model-assistant',
			chatId: 'disabled-model-chat',
			role: 'assistant',
			llmProvider: 'bedrock',
			llmModelId: 'apac.anthropic.claude-sonnet-5-5',
			inputNoCacheTokens: 1_000_000,
			totalTokens: 1_000_000,
		});
		const twinPrice = getBuiltInModelPrices('bedrock', 'us.anthropic.claude-sonnet-5-5')?.inputNoCache;

		const records = await getMessagesUsageByUser(DISABLED_MODEL_PROJECT_ID, { period: { value: 1, unit: 'day' } });

		expect(twinPrice).toBeGreaterThan(0);
		expect(records.at(-1)?.users[0]?.totalCost).toBeCloseTo(twinPrice ?? 0);
	});

	it('prices a decision call and leaves a decision-only vendor out of the provider filter', async () => {
		await db.insert(s.llmInference).values({
			id: 'decision-inference',
			projectId: PROJECT_ID,
			userId: USER_ID,
			type: 'decision',
			llmProvider: 'typesafe',
			llmModelId: 'jev-latest',
			inputNoCacheTokens: 1_000_000,
			outputTotalTokens: 1_000_000,
			totalTokens: 2_000_000,
		});

		const records = await getMessagesUsageByUser(PROJECT_ID, { period: { value: 1, unit: 'day' } });

		const users = records.flatMap((record) => record.users);
		expect(users).toHaveLength(1);
		expect(users[0].totalCost).toBeCloseTo(0.042);
		await expect(getUsedProviders(PROJECT_ID)).resolves.toEqual([]);
	});

	it('computes usage of a project that has used no model yet', async () => {
		const records = await getMessagesUsageByUser(OTHER_PROJECT_ID, { period: { value: 1, unit: 'day' } });

		expect(records).toEqual([{ date: expect.any(String), users: [] }]);
	});

	it('scopes every usage aggregate and provider to one user', async () => {
		const now = new Date();
		await db.insert(s.chatMessage).values([
			{ id: 'own-message', chatId: CHAT_ID, role: 'user', source: 'web', createdAt: now },
			{
				id: 'own-assistant',
				chatId: CHAT_ID,
				role: 'assistant',
				llmProvider: 'anthropic',
				llmModelId: 'claude-haiku-4-5',
				totalTokens: 100,
				createdAt: now,
			},
			{ id: 'other-message', chatId: OTHER_USER_CHAT_ID, role: 'user', source: 'web', createdAt: now },
		]);
		await db.insert(s.llmInference).values({
			id: 'other-inference',
			projectId: PROJECT_ID,
			userId: OTHER_USER_ID,
			chatId: OTHER_USER_CHAT_ID,
			type: 'title_generation',
			llmProvider: 'openai',
			llmModelId: 'gpt-4o',
			totalTokens: 50,
			createdAt: now,
		});
		const period = { value: 15, unit: 'day' as const };

		const [usage, byUser, total, providers] = await Promise.all([
			getMessagesUsage(PROJECT_ID, { period }, USER_ID),
			getMessagesUsageByUser(PROJECT_ID, { period }, USER_ID),
			getTotalUsage(PROJECT_ID, { period }, USER_ID),
			getUsedProviders(PROJECT_ID, USER_ID),
		]);

		expect(usage.reduce((sum, record) => sum + record.messageCount, 0)).toBe(1);
		expect(usage.reduce((sum, record) => sum + record.totalTokens, 0)).toBe(100);
		expect(byUser.flatMap((record) => record.users).map((user) => user.userName)).toEqual(['Usage User']);
		expect(total).toEqual({ totalMessages: 1, uniqueUsers: 1 });
		expect(providers).toEqual(['anthropic']);
	});

	it('applies user and source filters to the per-user breakdown', async () => {
		const now = new Date();
		await db.insert(s.chatMessage).values([
			{ id: 'filtered-web', chatId: CHAT_ID, role: 'user', source: 'web', createdAt: now },
			{ id: 'filtered-slack', chatId: CHAT_ID, role: 'user', source: 'slack', createdAt: now },
			{ id: 'filtered-other', chatId: OTHER_USER_CHAT_ID, role: 'user', source: 'web', createdAt: now },
		]);

		const byUser = await getMessagesUsageByUser(PROJECT_ID, {
			period: { value: 15, unit: 'day' },
			userNames: ['Usage User'],
			sources: ['slack'],
		});
		const today = byUser.find((record) => record.date === formatDate(now, 'day'));

		expect(today?.users).toEqual([{ userName: 'Usage User', messageCount: 1, totalTokens: 0, totalCost: 0 }]);
	});

	it('sums the cost of a chat from its messages and the inferences run for it', async () => {
		await db
			.insert(s.chatMessage)
			.values([
				{ id: 'chat-cost-user', chatId: CHAT_ID, role: 'user' },
				pricedAssistantMessage('chat-cost-assistant', CHAT_ID),
				pricedAssistantMessage('chat-cost-other-chat', OTHER_USER_CHAT_ID),
			]);
		await db
			.insert(s.llmInference)
			.values([pricedInference('chat-cost-subagent', CHAT_ID), pricedInference('chat-cost-unrelated', null)]);
		const inputPrice = getBuiltInModelPrices('openai', 'gpt-4o')?.inputNoCache ?? 0;
		mocks.getAllProjectLlmConfigs.mockClear();

		const cost = await getChatCost(PROJECT_ID, CHAT_ID);

		expect(inputPrice).toBeGreaterThan(0);
		expect(cost).toBeCloseTo(2 * inputPrice);
		expect(mocks.getAllProjectLlmConfigs).toHaveBeenCalledTimes(1);
	});

	it.each([
		['message', { llmModelId: 'unpriced-model' }, { llmModelId: 'gpt-4o' }],
		['inference', { llmModelId: 'gpt-4o' }, { llmModelId: 'unpriced-model' }],
	])('has no chat cost when a %s ran on a model with no price', async (_kind, message, inference) => {
		await db.insert(s.chatMessage).values({ ...pricedAssistantMessage('unpriced-assistant', CHAT_ID), ...message });
		await db.insert(s.llmInference).values({ ...pricedInference('unpriced-inference', CHAT_ID), ...inference });

		await expect(getChatCost(PROJECT_ID, CHAT_ID)).resolves.toBeNull();
	});
});

function pricedAssistantMessage(id: string, chatId: string) {
	return {
		id,
		chatId,
		role: 'assistant' as const,
		llmProvider: 'openai' as const,
		llmModelId: 'gpt-4o',
		inputNoCacheTokens: 1_000_000,
		totalTokens: 1_000_000,
	};
}

function pricedInference(id: string, chatId: string | null) {
	return {
		id,
		projectId: PROJECT_ID,
		userId: USER_ID,
		chatId,
		type: 'subagent' as const,
		llmProvider: 'openai' as const,
		llmModelId: 'gpt-4o',
		inputNoCacheTokens: 1_000_000,
		totalTokens: 1_000_000,
	};
}

function appendSavedUsagePeriod(savedUsagePeriod: SavedUsagePeriod) {
	return (current: StoredUserPreferences): StoredUserPreferences => {
		const projectPreferences = current.projectPreferences?.[PROJECT_ID] ?? {};
		return {
			...current,
			projectPreferences: {
				...current.projectPreferences,
				[PROJECT_ID]: {
					...projectPreferences,
					savedUsagePeriods: [...(projectPreferences.savedUsagePeriods ?? []), savedUsagePeriod],
				},
			},
		};
	};
}
