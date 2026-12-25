import '../../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../../src/db/abstractSchema';
import { db } from '../../../src/db/db';
import { registerStoryMonitoringTools } from '../../../src/mcp/tools/story-monitoring';
import type { McpUserRole } from '../../../src/types/mcp-endpoint';
import { createMcpContext, FakeMcpServer } from '../../helpers/fake-mcp-server';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const TOOL_NAMES = ['get_stories_monitoring', 'get_story_monitoring', 'bulk_update_stories'];
const HOURLY = { isLive: true, cacheSchedule: '0 * * * *', cacheScheduleDescription: 'Every hour' };

function serverFor(role: McpUserRole): FakeMcpServer {
	const server = new FakeMcpServer();
	registerStoryMonitoringTools(server.asMcpServer(), createMcpContext({ role }));
	return server;
}

async function readStory(id: string) {
	const [story] = await db.select().from(s.story).where(eq(s.story.id, id));
	return story;
}

describe('MCP story monitoring tools', () => {
	const admin = serverFor('admin');

	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: 'user-1', name: 'Admin', email: 'admin@example.com' },
			{ id: 'owner-1', name: 'Owner', email: 'owner@example.com' },
		]);
		await db.insert(s.project).values([
			{ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' },
			{ id: 'project-2', name: 'Other', type: 'local', path: '/tmp/other' },
		]);
		await db.insert(s.chat).values({ id: 'chat-1', projectId: 'project-1', userId: 'owner-1', title: 'Chat' });
	});

	beforeEach(async () => {
		await db.delete(s.story);
		await db.delete(s.scheduledJob);
		await db.insert(s.story).values([
			{ id: 'private-live', chatId: 'chat-1', slug: 'orders', title: 'Orders', ...HOURLY },
			{ id: 'private-draft', projectId: 'project-1', userId: 'owner-1', slug: 'draft', title: 'Draft' },
			{ id: 'elsewhere', projectId: 'project-2', userId: 'owner-1', slug: 'elsewhere', title: 'Elsewhere' },
		]);
	});

	afterAll(() => {
		db.$client.close();
	});

	it.each<{ role: McpUserRole; expected: string[] }>([
		{ role: 'admin', expected: TOOL_NAMES },
		{ role: 'context_admin', expected: [] },
		{ role: 'user', expected: [] },
	])('registers the tools for $role: $expected', ({ role, expected }) => {
		expect([...serverFor(role).tools.keys()]).toEqual(expected);
	});

	it('lists the stories other members keep private, and only the ones a filter matches', async () => {
		const everything = await admin.call('get_stories_monitoring', { limit: 1 });
		const unread = await admin.call('get_stories_monitoring', { only: 'unread', limit: 100 });

		expect(everything.structuredContent).toMatchObject({ matchingStories: 2 });
		expect(everything.structuredContent?.stories).toHaveLength(1);
		expect(unread.structuredContent?.stories).toEqual([
			expect.objectContaining({ id: 'private-live', owner: 'Owner', status: 'live', schedule: 'Every hour' }),
		]);
	});

	it('archives the stories of the project and reports the one of another project', async () => {
		const result = await admin.call('bulk_update_stories', {
			story_ids: ['private-live', 'private-draft', 'elsewhere'],
			action: 'archive',
		});

		expect(result.structuredContent).toEqual({
			updated: ['private-live', 'private-draft'],
			failed: [{ storyId: 'elsewhere', title: null, error: 'Story not found.' }],
		});
		expect((await readStory('private-live')).archivedAt).not.toBeNull();
		expect((await readStory('elsewhere')).archivedAt).toBeNull();
	});

	it('puts several stories on one schedule, then stops them', async () => {
		const storyIds = ['private-live', 'private-draft'];

		await admin.call('bulk_update_stories', {
			story_ids: storyIds,
			action: 'set_live',
			live: { enabled: true, refresh_schedule: '0 9 * * 1', refresh_schedule_description: 'every Monday' },
		});
		expect(await readStory('private-draft')).toMatchObject({ isLive: true, cacheSchedule: '0 9 * * 1' });
		expect(await db.select().from(s.scheduledJob)).toHaveLength(2);

		await admin.call('bulk_update_stories', { story_ids: storyIds, action: 'set_live', live: { enabled: false } });
		expect(await readStory('private-live')).toMatchObject({ isLive: false, cacheSchedule: null });
		expect(await db.select().from(s.scheduledJob)).toHaveLength(0);
	});

	it('sets the daily cost limit, and asks for the value an action needs', async () => {
		await admin.call('bulk_update_stories', {
			story_ids: ['private-live'],
			action: 'set_cost_limit',
			daily_cost_limit_usd: 5,
		});
		const missing = await admin.call('bulk_update_stories', { story_ids: ['private-live'], action: 'set_live' });

		expect((await readStory('private-live')).dailyCostLimitUsd).toBe(5);
		expect(missing).toMatchObject({
			isError: true,
			content: [{ text: expect.stringContaining('`live` is required') }],
		});
	});

	it('turns off a public link in the name of the admin', async () => {
		await db
			.insert(s.storyPublicLink)
			.values({ storyId: 'private-live', projectId: 'project-1', token: 'token-1', createdByUserId: 'owner-1' });

		await admin.call('bulk_update_stories', { story_ids: ['private-live'], action: 'disable_public_link' });

		expect(await db.select().from(s.storyPublicLink)).toEqual([]);
		expect(
			await db
				.select({ userId: s.activity.userId, type: s.activity.type, storyId: s.activity.storyId })
				.from(s.activity),
		).toEqual([{ userId: 'user-1', type: 'story.public_link_disabled', storyId: 'private-live' }]);
	});

	it('shows the schedule of one story and refuses a story of another project', async () => {
		const story = await admin.call('get_story_monitoring', { story_id: 'private-live' });
		const foreign = await admin.call('get_story_monitoring', { story_id: 'elsewhere' });

		expect(story.structuredContent).toMatchObject({
			title: 'Orders',
			isLive: true,
			refresh: { schedule: '0 * * * *', failedRuns: 0, lastFailures: [] },
			delivery: null,
		});
		expect(story.structuredContent?.days).toHaveLength(14);
		expect(foreign).toMatchObject({
			isError: true,
			content: [
				{
					text: 'Tool `get_story_monitoring` failed. Reason: Story not found: elsewhere Action: Check the story ID and that it belongs to this project, then try again.',
				},
			],
		});
	});
});
