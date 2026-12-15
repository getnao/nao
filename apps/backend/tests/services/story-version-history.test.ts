import '../../src/env';

import type { StoryCreationSource, StoryVersionOrigin } from '@nao/shared/types';
import type { Tool } from 'ai';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import storyTool from '../../src/agents/tools/story';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	createStoryVersion,
	getLatestVersionByStoryId,
	StoryVersionConflictError,
} from '../../src/queries/story.queries';
import {
	acquireStoryEditLock,
	releaseAgentStoryEditLocks,
	releaseStoryEditLock,
} from '../../src/services/story-edit-lock.service';
import { getStoryOrigin, listStoryVersionChanges, withCreationSources } from '../../src/services/story-version-history';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'history-project';
const OWNER_ID = 'history-owner';
const VIEWER_ID = 'history-viewer';
const ORIGIN_CHAT_ID = 'history-origin-chat';
const QUESTION_CHAT_ID = 'history-question-chat';
const OTHER_CHAT_ID = 'history-other-chat';
const DELETED_CHAT_ID = 'history-deleted-chat';
const SLACK_CHAT_ID = 'history-slack-chat';
const AUTOMATION_CHAT_ID = 'history-automation-chat';
const MCP_CHAT_ID = 'history-mcp-chat';
const CONTINUED_CHAT_ID = 'history-continued-chat';
const AUTOMATION_ID = 'history-automation';
const STORY_ID = 'history-story';
const SLUG = 'revenue';
const STORY = { id: STORY_ID, chatId: ORIGIN_CHAT_ID };

describe('story version history', () => {
	beforeAll(seed);

	afterAll(() => {
		db.$client.close();
	});

	it('names where each version came from and who made it', async () => {
		await editWithAgent(ORIGIN_CHAT_ID, '# Revenue v2');
		await editWithAgent(QUESTION_CHAT_ID, '# Revenue v3');
		await editWithAgent(OTHER_CHAT_ID, '# Revenue v4');
		await saveByHand(OWNER_ID, '# Revenue v5');

		const changes = await listStoryVersionChanges(STORY, OWNER_ID);

		expect([...changes.values()].map((change) => change.via)).toEqual([
			'agent',
			'original_chat',
			'quick_question',
			'chat',
			'editor',
		]);
		expect(changes.get(5)?.author).toEqual({ id: OWNER_ID, name: 'Owner' });
	});

	it('links the chats a version came from to their owner only', async () => {
		const ownerChanges = await listStoryVersionChanges(STORY, OWNER_ID);
		const viewerChanges = await listStoryVersionChanges(STORY, VIEWER_ID);

		expect(ownerChanges.get(4)?.chat).toEqual({ id: OTHER_CHAT_ID, title: 'Another analysis' });
		expect(viewerChanges.get(4)).toMatchObject({ via: 'chat', chat: null, author: { name: 'Owner' } });
	});

	it('describes a version made before its origin was recorded by who wrote it', async () => {
		const changes = await listStoryVersionChanges(STORY, OWNER_ID);

		expect(changes.get(1)).toEqual({ author: null, via: 'agent', chat: null });
	});

	it.each<
		[
			string,
			{ chatId: string | null; origin: StoryVersionOrigin | null; sourceChatId: string | null },
			string,
			unknown,
		]
	>([
		[
			'the chat that created it, not one it was opened in later',
			{ chatId: OTHER_CHAT_ID, origin: 'agent', sourceChatId: ORIGIN_CHAT_ID },
			OWNER_ID,
			{ via: 'chat', chatId: ORIGIN_CHAT_ID, title: 'Revenue analysis', updatedAt: expect.any(Date) },
		],
		[
			'the chat of a story made before its origin was recorded',
			{ chatId: ORIGIN_CHAT_ID, origin: null, sourceChatId: null },
			OWNER_ID,
			{ via: 'chat', chatId: ORIGIN_CHAT_ID, title: 'Revenue analysis', updatedAt: expect.any(Date) },
		],
		[
			'MCP for a story it made, even once opened in a chat',
			{ chatId: OTHER_CHAT_ID, origin: 'mcp', sourceChatId: null },
			OWNER_ID,
			{ via: 'mcp' },
		],
		[
			'a copy for a duplicated story',
			{ chatId: null, origin: 'copy', sourceChatId: null },
			OWNER_ID,
			{ via: 'copy' },
		],
		[
			'nothing for a story whose first version was saved by hand',
			{ chatId: OTHER_CHAT_ID, origin: 'editor', sourceChatId: null },
			OWNER_ID,
			null,
		],
		[
			'a deleted chat',
			{ chatId: null, origin: 'agent', sourceChatId: DELETED_CHAT_ID },
			OWNER_ID,
			{ via: 'deleted_chat' },
		],
		[
			'a chat that no longer exists',
			{ chatId: null, origin: 'agent', sourceChatId: null },
			OWNER_ID,
			{ via: 'deleted_chat' },
		],
		[
			"someone else's chat without its title",
			{ chatId: null, origin: 'agent', sourceChatId: ORIGIN_CHAT_ID },
			VIEWER_ID,
			{ via: 'member_chat', ownerName: 'Owner' },
		],
	])('tells the origin of a story as %s', async (_case, story, viewerId, expected) => {
		const storyId = await insertStoryCreatedBy(story);

		const origin = await getStoryOrigin({ id: storyId, chatId: story.chatId }, viewerId);

		expect(origin).toEqual(expected);
	});

	it.each<[string, Parameters<typeof insertStoryCreatedBy>[0], StoryCreationSource | null]>([
		['a Slack chat', { chatId: null, origin: 'agent', sourceChatId: SLACK_CHAT_ID }, 'slack'],
		['a nao chat', { chatId: OTHER_CHAT_ID, origin: 'agent', sourceChatId: ORIGIN_CHAT_ID }, 'chat'],
		['an automation run', { chatId: AUTOMATION_CHAT_ID, origin: null, sourceChatId: null }, 'automation'],
		['an MCP client', { chatId: SLACK_CHAT_ID, origin: 'mcp', sourceChatId: null }, 'mcp'],
		['a chat asked from an MCP client', { chatId: null, origin: 'agent', sourceChatId: MCP_CHAT_ID }, 'mcp'],
		[
			'a nao chat continued from an MCP client afterwards',
			{ chatId: null, origin: 'agent', sourceChatId: CONTINUED_CHAT_ID },
			'chat',
		],
		['a chat that no longer exists', { chatId: null, origin: 'agent', sourceChatId: null }, null],
	])('tells a story was first made in %s', async (_case, story, expected) => {
		const storyId = await insertStoryCreatedBy(story);

		const [listed] = await withCreationSources([{ id: storyId, chatId: story.chatId }], (item) => item.id);

		expect(listed.creationSource).toBe(expected);
	});

	it('labels the versions of the chat that created a story it was later opened elsewhere', async () => {
		const storyId = await insertStoryCreatedBy({
			chatId: OTHER_CHAT_ID,
			origin: 'agent',
			sourceChatId: ORIGIN_CHAT_ID,
		});
		await db.insert(s.storyVersion).values({
			storyId,
			version: 2,
			code: '# v2',
			action: 'replace',
			source: 'assistant',
			origin: 'agent',
			sourceChatId: OTHER_CHAT_ID,
		});

		const changes = await listStoryVersionChanges({ id: storyId, chatId: OTHER_CHAT_ID }, OWNER_ID);

		expect([...changes.values()].map((change) => change.via)).toEqual(['original_chat', 'chat']);
	});

	it('keeps the agent from editing while someone else edits the story, and names them', async () => {
		await acquireStoryEditLock(STORY_ID, { userId: VIEWER_ID, chatId: null });

		const output = await runAgentEdit(OTHER_CHAT_ID, '# Overwritten');

		expect(output).toMatchObject({
			success: false,
			error: expect.stringContaining('Viewer is editing this story'),
		});
		await releaseStoryEditLock(STORY_ID, { userId: VIEWER_ID, chatId: null });
	});

	it('keeps the first of two saves made on the same version and turns down the second', async () => {
		await expect(saveByHand(OWNER_ID, '# Owner edit', 5)).resolves.toMatchObject({ version: 6 });
		await expect(saveByHand(VIEWER_ID, '# Viewer edit', 5)).rejects.toBeInstanceOf(StoryVersionConflictError);

		expect(await getLatestVersionByStoryId(STORY_ID)).toMatchObject({ version: 6, code: '# Owner edit' });
		await expect(saveByHand(VIEWER_ID, '# Viewer edit', 6)).resolves.toMatchObject({ version: 7 });
	});

	it('turns down a save based on a version the story never had', async () => {
		const latest = await getLatestVersionByStoryId(STORY_ID);

		await expect(saveByHand(OWNER_ID, '# Ahead', (latest?.version ?? 0) + 30)).rejects.toBeInstanceOf(
			StoryVersionConflictError,
		);
		expect(await getLatestVersionByStoryId(STORY_ID)).toMatchObject({ version: latest?.version });
	});
});

function saveByHand(authorId: string, code: string, basedOnVersion?: number) {
	return createStoryVersion({
		chatId: ORIGIN_CHAT_ID,
		slug: SLUG,
		title: 'Revenue',
		code,
		action: 'replace',
		source: 'user',
		origin: 'editor',
		authorId,
		sourceChatId: null,
		basedOnVersion,
	});
}

async function editWithAgent(chatId: string, code: string) {
	const output = await runAgentEdit(chatId, code);
	await releaseAgentStoryEditLocks(chatId);
	expect(output).toMatchObject({ success: true });
}

function runAgentEdit(chatId: string, code: string) {
	const tool = storyTool as Tool<{ action: 'replace'; id: string; code: string }, { success: boolean }>;
	return executeTool(
		tool,
		{ action: 'replace', id: STORY_ID, code },
		createToolContext({ chatId, userId: OWNER_ID, projectId: PROJECT_ID, userGroupFeatures: ['storyCreation'] }),
	);
}

let insertedStoryCount = 0;

async function insertStoryCreatedBy(story: {
	chatId: string | null;
	origin: StoryVersionOrigin | null;
	sourceChatId: string | null;
}): Promise<string> {
	insertedStoryCount += 1;
	const storyId = `history-created-story-${insertedStoryCount}`;
	await db.insert(s.story).values({
		id: storyId,
		slug: storyId,
		title: 'Created',
		...(story.chatId ? { chatId: story.chatId } : { projectId: PROJECT_ID, userId: VIEWER_ID }),
	});
	await db.insert(s.storyVersion).values({
		storyId,
		version: 1,
		code: '# Created',
		action: 'create',
		source: 'assistant',
		origin: story.origin,
		sourceChatId: story.sourceChatId,
	});
	return storyId;
}

async function seed() {
	await db.insert(s.user).values([
		{ id: OWNER_ID, name: 'Owner', email: 'history-owner@example.com' },
		{ id: VIEWER_ID, name: 'Viewer', email: 'history-viewer@example.com' },
	]);
	await db.insert(s.project).values({ id: PROJECT_ID, name: 'History', type: 'local', path: '/tmp/history' });
	await db.insert(s.chat).values([
		{ id: ORIGIN_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Revenue analysis' },
		{
			id: QUESTION_CHAT_ID,
			userId: OWNER_ID,
			projectId: PROJECT_ID,
			title: 'Revenue',
			forkMetadata: { type: 'story_question', id: STORY_ID, title: 'Revenue', authorName: 'Owner' },
		},
		{ id: OTHER_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Another analysis' },
		{ id: 'history-unrelated-chat', userId: OWNER_ID, projectId: PROJECT_ID, title: 'Unrelated' },
		{ id: DELETED_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Gone', deletedAt: new Date() },
		{ id: SLACK_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Slack', slackThreadId: 'thread-1' },
		{ id: AUTOMATION_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Weekly revenue' },
		{ id: MCP_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Asked from Claude' },
		{ id: CONTINUED_CHAT_ID, userId: OWNER_ID, projectId: PROJECT_ID, title: 'Continued from Claude' },
	]);
	await db.insert(s.chatMessage).values([
		{ chatId: MCP_CHAT_ID, role: 'user', source: 'mcp' },
		{ chatId: CONTINUED_CHAT_ID, role: 'user', source: 'web', createdAt: new Date(Date.now() - 60_000) },
		{ chatId: CONTINUED_CHAT_ID, role: 'user', source: 'mcp', createdAt: new Date(Date.now() + 60_000) },
	]);
	await db
		.insert(s.automation)
		.values({ id: AUTOMATION_ID, projectId: PROJECT_ID, userId: OWNER_ID, title: 'Weekly', prompt: 'Revenue' });
	await db.insert(s.automationRun).values({ automationId: AUTOMATION_ID, chatId: AUTOMATION_CHAT_ID });
	await db.insert(s.story).values({ id: STORY_ID, chatId: ORIGIN_CHAT_ID, slug: SLUG, title: 'Revenue' });
	await db
		.insert(s.storyVersion)
		.values({ storyId: STORY_ID, version: 1, code: '# Revenue', action: 'create', source: 'assistant' });
}
