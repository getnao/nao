import '../../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../../src/db/abstractSchema';
import { db } from '../../../src/db/db';
import { registerAppPreviewTool } from '../../../src/mcp/tools/app-preview';
import { createMcpContext, FakeMcpServer } from '../../helpers/fake-mcp-server';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../../src/services/user-group-context-access.service', async (importOriginal) => ({
	...(await importOriginal<object>()),
	hasEffectiveWarehouseRestrictions: async () => false,
}));

const customStory = vi.hoisted(() => ({
	version: { storyId: 'custom-story', title: 'Custom', queryIds: ['query-a'] },
	storedRows: { 'query-a': { columns: ['month'], data: [{ month: 'Jan' }] } },
	buildDocument: vi.fn(async () => '<html>Custom story preview</html>'),
}));
vi.mock('../../../src/services/custom-story', async (importOriginal) => ({
	...(await importOriginal<object>()),
	getLatestCustomStoryVersionByStoryId: async () => customStory.version,
	getStoredCustomStoryQueryDataByStoryId: async () => customStory.storedRows,
}));
vi.mock('../../../src/services/custom-story-export', () => ({
	buildCustomStoryDocumentByStoryId: customStory.buildDocument,
}));

const server = new FakeMcpServer();
registerAppPreviewTool(server.asMcpServer(), createMcpContext(), []);

describe('get_app_preview', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: 'user-1', name: 'Reader', email: 'reader@example.com' },
			{ id: 'user-2', name: 'Owner', email: 'owner@example.com' },
		]);
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values([
			{ id: 'chat-2', projectId: 'project-1', userId: 'user-2', title: 'Chat' },
			{ id: 'chat-ask', projectId: 'project-1', userId: 'user-1', title: 'Ask' },
		]);
		await db.insert(s.story).values([
			{ id: 'own-story', projectId: 'project-1', userId: 'user-1', slug: 'own', title: 'Own' },
			{ id: 'shared-story', chatId: 'chat-2', slug: 'shared', title: 'Shared' },
			{ id: 'private-story', chatId: 'chat-2', slug: 'private', title: 'Private' },
			{
				id: 'custom-story',
				projectId: 'project-1',
				userId: 'user-1',
				slug: 'custom',
				title: 'Custom',
				format: 'custom',
			},
			{ id: 'ask-story', projectId: 'project-1', userId: 'user-1', slug: 'ask', title: 'Ask' },
		]);
		await db.insert(s.storyVersion).values([
			...['own-story', 'shared-story', 'private-story', 'custom-story'].map((storyId) => ({
				storyId,
				version: 1,
				code: `# ${storyId}`,
				action: 'create' as const,
				source: 'user' as const,
			})),
			{
				storyId: 'ask-story',
				version: 1,
				code: '# Ask\n\n<table query_id="query-ask" title="Ask rows" />',
				action: 'create' as const,
				source: 'user' as const,
			},
		]);
		await db.insert(s.storyAppState).values([
			{
				storyId: 'custom-story',
				scope: 'user',
				userId: 'user-1',
				key: 'region',
				value: 'north',
				updatedBy: 'user-1',
			},
			{
				storyId: 'custom-story',
				scope: 'user',
				userId: 'user-2',
				key: 'region',
				value: 'south',
				updatedBy: 'user-2',
			},
			{
				storyId: 'custom-story',
				scope: 'project',
				userId: null,
				key: 'theme',
				value: 'dark',
				updatedBy: 'user-1',
			},
		]);
		await db.insert(s.chatMessage).values({ id: 'ask-message', chatId: 'chat-ask', role: 'assistant' });
		await db.insert(s.messagePart).values({
			messageId: 'ask-message',
			order: 0,
			type: 'tool-execute_sql',
			toolName: 'execute_sql',
			toolCallId: 'query-ask-call',
			queryId: 'query-ask',
			toolState: 'output-available',
			toolInput: { sql_query: 'select 1' },
			toolOutput: { id: 'query-ask', columns: ['month'], data: [{ month: 'AskNaoMonth' }] },
		});
		await db.insert(s.sharedStory).values({
			id: 'share-1',
			storyId: 'shared-story',
			projectId: 'project-1',
			userId: 'user-2',
			visibility: 'specific',
		});
		await db.insert(s.sharedStoryAccess).values({ sharedStoryId: 'share-1', userId: 'user-1' });
		await db.insert(s.mcpCallLog).values([
			{ id: 'log-1', projectId: 'project-1', userId: 'user-1', toolName: 'execute_sql', success: true },
			{ id: 'log-2', projectId: 'project-1', userId: 'user-2', toolName: 'execute_sql', success: true },
		]);
		const expiresAt = new Date(Date.now() + 60_000);
		await db.insert(s.mcpQueryData).values(
			[
				['query-own', 'log-1', 'Jan', expiresAt],
				['query-other', 'log-2', 'Jan', expiresAt],
				['query-huge', 'log-1', 'x'.repeat(5 * 1024 * 1024), expiresAt],
				['query-expired', 'log-1', 'ExpiredMonth', new Date(Date.now() - 60_000)],
			].map(([queryId, callLogId, month, expiry]) => ({
				queryId,
				callLogId,
				projectId: 'project-1',
				columns: ['month', 'revenue'],
				data: [{ month, revenue: 10 }],
				expiresAt: expiry,
			})),
		);
		await db.insert(s.mcpChartEmbed).values(
			[
				['chart-own', 'query-own'],
				['chart-other', 'query-other'],
				['chart-huge', 'query-huge'],
				['chart-expired', 'query-expired'],
			].map(([chartEmbedId, queryId]) => ({
				chartEmbedId,
				queryId,
				chartConfig: {
					chartType: 'bar' as const,
					xAxisKey: 'month',
					xAxisType: 'category' as const,
					series: [{ data_key: 'revenue' }],
					title: 'Revenue by month',
				},
			})),
		);
	});

	it.each([
		['an own story', 'story', 'own-story', 'Own'],
		['a story shared with the user', 'story', 'shared-story', 'Shared'],
		["a chart from the user's own query", 'chart', 'chart-own', 'Revenue by month'],
		['a chart whose query rows have expired', 'chart', 'chart-expired', 'ExpiredMonth'],
	])('builds the preview of %s', async (_, kind, id, title) => {
		const result = await server.call('get_app_preview', { kind, id });

		expect(result.isError).toBeUndefined();
		expect(result.structuredContent?.html).toEqual(expect.stringContaining(title));
	});

	it("builds a custom story preview from the stored rows and the user's own state", async () => {
		const result = await server.call('get_app_preview', { kind: 'story', id: 'custom-story' });

		expect(result.structuredContent?.html).toEqual(expect.stringContaining('Custom story preview'));
		expect(result.structuredContent?.html).toEqual(expect.stringContaining('nao-embed-size'));
		expect(customStory.buildDocument).toHaveBeenCalledWith(
			'custom-story',
			customStory.version,
			customStory.storedRows,
			'light',
			{ state: { shared: { theme: 'dark' }, own: { region: 'north' } } },
		);
	});

	it('uses the ask_nao chat for a standalone story preview when the app passes that chat id', async () => {
		const withChat = await server.call('get_app_preview', {
			kind: 'story',
			id: 'ask-story',
			chatId: 'chat-ask',
		});
		const withoutChat = await server.call('get_app_preview', { kind: 'story', id: 'ask-story' });
		const otherUsersChat = await server.call('get_app_preview', {
			kind: 'story',
			id: 'ask-story',
			chatId: 'chat-2',
		});

		expect(withChat.structuredContent?.html).toEqual(expect.stringContaining('AskNaoMonth'));
		expect(withoutChat.structuredContent?.html).not.toEqual(expect.stringContaining('AskNaoMonth'));
		expect(otherUsersChat.structuredContent?.html).not.toEqual(expect.stringContaining('AskNaoMonth'));
	});

	it.each([
		['a story nobody shared with the user', 'story', 'private-story'],
		["a chart built on another member's query", 'chart', 'chart-other'],
		['a chart too large to pass through the host', 'chart', 'chart-huge'],
	])('refuses the preview of %s', async (_, kind, id) => {
		const result = await server.call('get_app_preview', { kind, id });

		expect(result.isError).toBe(true);
		expect(result.structuredContent).toBeUndefined();
	});
});
