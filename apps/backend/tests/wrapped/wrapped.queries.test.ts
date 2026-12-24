import '../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import type { ToolState } from '../../src/types/chat';
import type { MessageSource } from '../../src/types/chat';
import { EMPTY_MEMBER_SIGNALS, type WrappedDeck } from '../../src/wrapped/types';
import {
	countWrappedDecks,
	getMemberLastProjectId,
	getStoredWrappedDeck,
	getUserPromptTexts,
	hasActivityPrompt,
	listMemberSignals,
	listOrgActivityPrompts,
	listOrgStoryViews,
	listOrgWrappedStats,
	listToolCalls,
	replaceWrappedDecks,
	saveWrappedDecks,
	saveWrappedSummary,
} from '../../src/wrapped/wrapped.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'wrapped-org';
const OTHER_ORG_ID = 'wrapped-other-org';
const CHAT_OWNER_ID = 'wrapped-owner';
const SENDER_ID = 'wrapped-sender';
const FORMER_MEMBER_ID = 'wrapped-former-member';
const PROJECT_MEMBER_ID = 'wrapped-project-member';
const ARCHIVED_PROJECT_MEMBER_ID = 'wrapped-archived-project-member';
const WINDOW = { start: new Date(Date.UTC(2026, 0, 1)), end: new Date(Date.UTC(2027, 0, 1)) };
const IN_WINDOW = new Date(Date.UTC(2026, 5, 1));

let messageCount = 0;

describe('wrapped prompt queries', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values([
			{ id: ORG_ID, name: 'Wrapped Org', slug: 'wrapped-org' },
			{ id: OTHER_ORG_ID, name: 'Other Org', slug: 'other-org' },
		]);
		await db.insert(s.project).values([
			{ id: 'wrapped-project', orgId: ORG_ID, name: 'Project', type: 'local', path: '/tmp/a' },
			{ id: 'wrapped-other-project', orgId: OTHER_ORG_ID, name: 'Other', type: 'local', path: '/tmp/b' },
			{
				id: 'wrapped-archived-project',
				orgId: ORG_ID,
				name: 'Archived',
				type: 'local',
				path: '/tmp/archived',
				deactivatedAt: IN_WINDOW,
			},
		]);
		await db.insert(s.user).values([
			{ id: CHAT_OWNER_ID, name: 'Owner', email: 'owner@example.com' },
			{ id: SENDER_ID, name: 'Sender', email: 'sender@example.com' },
			{ id: FORMER_MEMBER_ID, name: 'Former', email: 'former@example.com' },
			{ id: PROJECT_MEMBER_ID, name: 'Project Member', email: 'project-member@example.com' },
			{ id: ARCHIVED_PROJECT_MEMBER_ID, name: 'Archived Member', email: 'archived-member@example.com' },
		]);
		await db.insert(s.orgMember).values([
			{ orgId: ORG_ID, userId: CHAT_OWNER_ID, role: 'admin' },
			{ orgId: ORG_ID, userId: SENDER_ID, role: 'user' },
			{ orgId: OTHER_ORG_ID, userId: CHAT_OWNER_ID, role: 'admin' },
		]);
		await db.insert(s.projectMember).values([
			{ projectId: 'wrapped-project', userId: PROJECT_MEMBER_ID, role: 'user' },
			{ projectId: 'wrapped-archived-project', userId: ARCHIVED_PROJECT_MEMBER_ID, role: 'user' },
		]);
		await db.insert(s.chat).values([
			{ id: 'chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-project' },
			{ id: 'deleted-chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-project', deletedAt: IN_WINDOW },
			{ id: 'other-org-chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-other-project' },
		]);

		await insertPrompt({ parts: ['first part', 'second part'] });
		await insertPrompt({ parts: ['typed in slack'], source: 'slack' });
		await insertPrompt({ parts: ['sent in a shared chat'], senderUserId: SENDER_ID });
		await insertPrompt({ parts: ['sent before leaving the org'], senderUserId: FORMER_MEMBER_ID });
		await insertPrompt({ parts: ['sent by a project member'], senderUserId: PROJECT_MEMBER_ID });
		await insertPrompt({
			parts: ['sent by a member of an archived project'],
			senderUserId: ARCHIVED_PROJECT_MEMBER_ID,
		});
		await insertPrompt({ parts: ['written by an automation'], source: 'automation' });
		await insertPrompt({ parts: ['asked from Claude through MCP'], source: 'mcp' });
		await insertPrompt({ parts: ['edited away'], supersededAt: IN_WINDOW });
		await insertPrompt({ parts: ['in a deleted chat'], chatId: 'deleted-chat' });
		await insertPrompt({ parts: ['in another org'], chatId: 'other-org-chat' });
		await insertPrompt({ parts: ['sent last year'], createdAt: new Date(Date.UTC(2025, 11, 31)) });
		await insertPrompt({ parts: ['answer of the agent'], role: 'assistant' });
	});

	it.each([
		[CHAT_OWNER_ID, ['first part\nsecond part', 'typed in slack']],
		[SENDER_ID, ['sent in a shared chat']],
		[FORMER_MEMBER_ID, []],
		[PROJECT_MEMBER_ID, ['sent by a project member']],
		[ARCHIVED_PROJECT_MEMBER_ID, []],
	])('returns only the human prompts of %s in the org and year', async (userId, expected) => {
		expect(await getUserPromptTexts(ORG_ID, userId, WINDOW)).toEqual(expected);
	});

	it('counts MCP prompts as activity, but not automation runs', async () => {
		const activity = await listOrgActivityPrompts(ORG_ID, WINDOW);
		expect(activity.map(({ userId, source }) => `${userId}:${source}`).sort()).toEqual(
			[
				`${CHAT_OWNER_ID}:web`,
				`${CHAT_OWNER_ID}:slack`,
				`${CHAT_OWNER_ID}:mcp`,
				`${SENDER_ID}:web`,
				`${PROJECT_MEMBER_ID}:web`,
			].sort(),
		);
	});

	it('finds the last project a member prompted in, including shared chats, skipping deactivated ones', async () => {
		await db.insert(s.project).values({
			id: 'wrapped-deactivated-project',
			orgId: ORG_ID,
			name: 'Deactivated',
			type: 'local',
			path: '/tmp/c',
			deactivatedAt: IN_WINDOW,
		});
		await db
			.insert(s.chat)
			.values({ id: 'deactivated-chat', userId: SENDER_ID, projectId: 'wrapped-deactivated-project' });
		await insertPrompt({
			parts: ['latest, in a deactivated project'],
			chatId: 'deactivated-chat',
			createdAt: new Date(),
		});

		expect(await getMemberLastProjectId(ORG_ID, SENDER_ID)).toBe('wrapped-project');
	});
});

describe('org Wrapped stats', () => {
	const STATS_ORG_ID = 'stats-org';
	const ANALYST_ID = 'stats-analyst';
	const VIEWER_ID = 'stats-viewer';
	const at = (minutes: number) => new Date(IN_WINDOW.getTime() + minutes * 60_000);

	beforeAll(async () => {
		await db.insert(s.organization).values({ id: STATS_ORG_ID, name: 'Stats Org', slug: 'stats-org' });
		await db
			.insert(s.project)
			.values({ id: 'stats-project', orgId: STATS_ORG_ID, name: 'Stats', type: 'local', path: '/tmp/s' });
		await db.insert(s.user).values([
			{ id: ANALYST_ID, name: 'Analyst', email: 'analyst@example.com' },
			{ id: VIEWER_ID, name: 'Viewer', email: 'viewer@example.com' },
		]);
		await db.insert(s.orgMember).values([
			{ orgId: STATS_ORG_ID, userId: ANALYST_ID, role: 'admin' },
			{ orgId: STATS_ORG_ID, userId: VIEWER_ID, role: 'viewer' },
		]);
		await db.insert(s.chat).values([
			{ id: 'stats-deep-dive', userId: ANALYST_ID, projectId: 'stats-project' },
			{ id: 'stats-quick', userId: ANALYST_ID, projectId: 'stats-project' },
			{ id: 'stats-glance', userId: VIEWER_ID, projectId: 'stats-project' },
		]);

		await insertPrompt({ parts: ['q1'], chatId: 'stats-deep-dive', createdAt: at(0) });
		await insertPrompt({ parts: ['q2'], chatId: 'stats-deep-dive', createdAt: at(20) });
		await insertPrompt({ parts: ['q3'], chatId: 'stats-quick', createdAt: at(120), source: 'mcp' });
		await insertPrompt({
			parts: ['reco'],
			chatId: 'stats-quick',
			createdAt: at(121),
			source: 'contextRecommendations',
		});
		await insertPrompt({ parts: ['look'], chatId: 'stats-deep-dive', senderUserId: VIEWER_ID, createdAt: at(60) });

		await insertToolCall('stats-deep-dive', 'output-available', at(1));
		await insertToolCall('stats-deep-dive', 'output-available', at(21));
		await insertToolCall('stats-deep-dive', 'output-error', at(22));
		await insertToolCall('stats-quick', 'output-available', at(122));
		await insertToolCall('stats-quick', 'output-available', new Date(WINDOW.end.getTime() + 1));
		for (const minute of [61, 62, 63]) {
			await insertToolCall('stats-deep-dive', 'output-available', at(minute));
		}
	});

	it('credits shared-chat tools to the sender of the turn and skips non-activity turns', async () => {
		const calls = await listToolCalls(['stats-deep-dive', 'stats-quick'], ['execute_sql'], WINDOW);
		expect(
			calls.sort((a, b) => +a.createdAt - +b.createdAt).map(({ userId, createdAt }) => [userId, createdAt]),
		).toEqual([
			[ANALYST_ID, at(1)],
			[ANALYST_ID, at(21)],
			[VIEWER_ID, at(61)],
			[VIEWER_ID, at(62)],
			[VIEWER_ID, at(63)],
		]);
	});

	it('counts every active member and ranks them on each metric', async () => {
		const stats = await listOrgWrappedStats(STATS_ORG_ID, WINDOW);

		expect(stats.sort((a, b) => a.userId.localeCompare(b.userId))).toEqual([
			{
				userId: ANALYST_ID,
				messages: 3,
				conversations: 2,
				sqlQueries: 2,
				hours: 1,
				topPct: { messages: 50, sqlQueries: 100, hours: 50, conversations: 50 },
				rank: { messages: 1, sqlQueries: 2, hours: 1, conversations: 1 },
			},
			{
				userId: VIEWER_ID,
				messages: 1,
				conversations: 1,
				sqlQueries: 3,
				hours: 0,
				topPct: { messages: 100, sqlQueries: 50, hours: 100, conversations: 100 },
				rank: { messages: 2, sqlQueries: 1, hours: 2, conversations: 2 },
			},
		]);
	});

	it.each([
		[ANALYST_ID, true],
		['stats-newcomer', false],
	])('tells whether %s was active in the window', async (userId, expected) => {
		expect(await hasActivityPrompt(STATS_ORG_ID, userId, WINDOW)).toBe(expected);
	});

	it('counts what each member did besides prompting, in the window only', async () => {
		const project = { projectId: 'stats-project' };
		const after = new Date(WINDOW.end.getTime() + 1);
		await db.insert(s.story).values([
			{
				id: 'stats-story',
				chatId: 'stats-deep-dive',
				slug: 'a',
				title: 'A',
				format: 'custom',
				...project,
				createdAt: at(30),
			},
			{ id: 'stats-story-2', chatId: 'stats-deep-dive', slug: 'b', title: 'B', ...project, createdAt: at(31) },
			{
				id: 'stats-standalone-1',
				userId: ANALYST_ID,
				slug: 's1',
				title: 'S1',
				...project,
				createdAt: at(32),
			},
			{
				id: 'stats-standalone-2',
				userId: ANALYST_ID,
				slug: 's2',
				title: 'S2',
				...project,
				createdAt: at(33),
			},
			{
				id: 'stats-standalone-3',
				userId: ANALYST_ID,
				slug: 's3',
				title: 'S3',
				...project,
				createdAt: at(34),
			},
			{ id: 'stats-archived', chatId: 'stats-quick', slug: 'c', title: 'C', ...project, archivedAt: at(40) },
		]);
		await db.insert(s.storyVersion).values(
			[at(30), at(32), at(34), after].map((createdAt, version) => ({
				storyId: 'stats-story',
				version,
				code: '',
				action: 'update' as const,
				source: 'assistant' as const,
				createdAt,
			})),
		);
		await db.insert(s.sharedStory).values({
			id: 'stats-shared-story',
			storyId: 'stats-story',
			userId: ANALYST_ID,
			...project,
			createdAt: at(35),
		});
		await db.insert(s.analyticsEvent).values([
			{
				type: 'page_view',
				assetType: 'story',
				actorUserId: VIEWER_ID,
				storyId: 'stats-story',
				...project,
				createdAt: at(36),
			},
			{
				type: 'page_view',
				assetType: 'story',
				storyId: 'stats-story',
				sharedStoryId: 'stats-shared-story',
				...project,
				createdAt: at(36),
			},
			{
				type: 'page_view',
				assetType: 'story',
				actorUserId: VIEWER_ID,
				storyId: 'stats-story-2',
				...project,
				createdAt: at(37),
			},
			{
				type: 'page_view',
				assetType: 'story',
				actorUserId: ANALYST_ID,
				storyId: 'stats-story',
				...project,
				createdAt: at(37),
			},
			{
				type: 'page_view',
				assetType: 'story',
				actorUserId: VIEWER_ID,
				storyId: 'stats-story',
				...project,
				createdAt: after,
			},
			{
				type: 'download',
				assetType: 'chat',
				actorUserId: VIEWER_ID,
				chatId: 'stats-glance',
				...project,
				createdAt: at(38),
			},
			{
				type: 'download',
				assetType: 'chat',
				actorUserId: VIEWER_ID,
				chatId: 'stats-glance',
				...project,
				createdAt: after,
			},
		]);
		await db
			.insert(s.mcpCallLog)
			.values({ userId: ANALYST_ID, toolName: 'ask', success: true, ...project, calledAt: at(39) });
		await db
			.insert(s.automation)
			.values({ userId: VIEWER_ID, title: 'Daily', prompt: 'go', ...project, createdAt: at(40) });

		await db
			.insert(s.chatMessage)
			.values({ id: 'stats-rated', chatId: 'stats-quick', role: 'assistant', createdAt: at(41) });
		await db.insert(s.messageFeedback).values({ messageId: 'stats-rated', vote: 'up', createdAt: at(42) });

		const signals = await listMemberSignals(STATS_ORG_ID, WINDOW);

		expect(signals.get(ANALYST_ID)).toEqual({
			...EMPTY_MEMBER_SIGNALS,
			mcpCalls: 1,
			stories: 5,
			maxStoriesOneChat: 2,
			storyVersions: 3,
			storiesWithVersions: 1,
			maxVersionsOneStory: 3,
			sharedStories: 1,
			pageViews: 1,
			storyViewers: 1,
			storyViews: 2,
			toolErrors: 1,
			feedback: 1,
		});
		expect(signals.get(VIEWER_ID)).toEqual({
			...EMPTY_MEMBER_SIGNALS,
			pageViews: 2,
			downloads: 1,
			authorsViewed: 1,
			automations: 1,
		});

		const storyViews = await listOrgStoryViews(STATS_ORG_ID, WINDOW);
		expect(storyViews.get(ANALYST_ID)).toEqual([
			{ id: 'stats-story', custom: true, title: 'A', views: 2 },
			{ id: 'stats-story-2', custom: false, title: 'B', views: 1 },
		]);
	});

	it('keeps the first deck saved for a member and year', async () => {
		const stored = { orgId: STATS_ORG_ID, userId: ANALYST_ID, year: 2026, windowEnd: WINDOW.end };
		await saveWrappedDecks([{ ...stored, deck: { messages: 3 } as WrappedDeck }]);
		await saveWrappedDecks([{ ...stored, deck: { messages: 9 } as WrappedDeck }]);

		expect(await getStoredWrappedDeck(STATS_ORG_ID, ANALYST_ID, 2026)).toEqual({ messages: 3, summary: null });

		const summary = { headline: 'First', blurb: 'The first one wins.', highlights: [] };
		await saveWrappedSummary(STATS_ORG_ID, ANALYST_ID, 2026, summary);
		await saveWrappedSummary(STATS_ORG_ID, ANALYST_ID, 2026, { ...summary, headline: 'Second' });
		expect(await getStoredWrappedDeck(STATS_ORG_ID, ANALYST_ID, 2026)).toEqual({ messages: 3, summary });
		expect(await countWrappedDecks(STATS_ORG_ID, 2026, VIEWER_ID)).toEqual({ decks: 1, mine: 0 });
		expect(await getStoredWrappedDeck(STATS_ORG_ID, ANALYST_ID, 2027)).toBeNull();

		await expect(
			replaceWrappedDecks(STATS_ORG_ID, 2026, [{ ...stored, deck: null as unknown as WrappedDeck }]),
		).rejects.toThrow();
		expect(await getStoredWrappedDeck(STATS_ORG_ID, ANALYST_ID, 2026)).toEqual({ messages: 3, summary });

		await replaceWrappedDecks(STATS_ORG_ID, 2026, [{ ...stored, deck: { messages: 9 } as WrappedDeck }]);
		expect(await getStoredWrappedDeck(STATS_ORG_ID, ANALYST_ID, 2026)).toEqual({ messages: 9, summary: null });
	});
});

async function insertToolCall(chatId: string, toolState: ToolState, createdAt: Date) {
	messageCount += 1;
	const messageId = `message-${messageCount}`;
	await db.insert(s.chatMessage).values({ id: messageId, chatId, role: 'assistant', createdAt });
	await db.insert(s.messagePart).values({
		messageId,
		order: 0,
		type: 'tool-execute_sql',
		toolName: 'execute_sql',
		toolCallId: `call-${messageId}`,
		toolState,
		toolInput: { sql_query: 'select 1' },
	});
}

async function insertPrompt(prompt: {
	parts: string[];
	chatId?: string;
	senderUserId?: string;
	source?: MessageSource;
	role?: 'user' | 'assistant';
	supersededAt?: Date;
	createdAt?: Date;
}) {
	messageCount += 1;
	const messageId = `message-${messageCount}`;
	await db.insert(s.chatMessage).values({
		id: messageId,
		chatId: prompt.chatId ?? 'chat',
		senderUserId: prompt.senderUserId,
		role: prompt.role ?? 'user',
		source: prompt.source ?? 'web',
		supersededAt: prompt.supersededAt,
		createdAt: prompt.createdAt ?? new Date(IN_WINDOW.getTime() + messageCount),
	});
	await db
		.insert(s.messagePart)
		.values(prompt.parts.map((text, order) => ({ messageId, order, type: 'text' as const, text })));
}
