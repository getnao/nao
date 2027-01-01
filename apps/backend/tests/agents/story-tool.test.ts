import '../../src/env';

import type { Tool } from 'ai';
import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import storyTool, { buildStoryToolDescription } from '../../src/agents/tools/story';
import { type StoryModelOutput, StoryOutput } from '../../src/components/tool-outputs/story';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { renderToMarkdown } from '../../src/lib/markdown';
import { getStoryByChatAndSlug } from '../../src/queries/story.queries';
import { listDraftFiles } from '../../src/queries/story-file.queries';
import * as dbtCharts from '../../src/services/dbt-charts.service';
import * as storyMount from '../../src/services/story-mount';
import type { ToolContext } from '../../src/types/tools';
import { failInsertsInto } from '../helpers/in-memory-db';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'story-tool-project';
const USER_ID = 'story-tool-user';
const CHAT_ID = 'story-tool-chat';
const OTHER_CHAT_ID = 'story-tool-other-chat';
const CHAT_IMAGE_ID = '6f96ebbc-5a0f-46b3-9d46-a92816f40ea3';
const OTHER_CHAT_IMAGE_ID = '24f83b4c-b9d2-4fe0-a4f9-aedc0bd65994';

beforeAll(seed);

afterAll(() => {
	db.$client.close();
});

describe('buildStoryToolDescription maps', () => {
	it('lists the columns each map_type requires', () => {
		const description = buildStoryToolDescription({ mapsEnabled: true });

		expect(description).toContain('map_type="points" needs latitude_key and longitude_key');
		expect(description).toContain('"scatter_bubble" also needs size_key');
		expect(description).toContain(
			'"choropleth" needs value_key plus region_key with region_boundaries or boundaries_url, or geometry_key',
		);
	});

	it('leaves maps out when they are disabled', () => {
		expect(buildStoryToolDescription({ mapsEnabled: false })).not.toContain('<map');
	});
});

describe('story create', () => {
	it('names the story after its title and returns its id', async () => {
		const output = await createStory('Weekly trips');

		const created = await getStoryByChatAndSlug(CHAT_ID, 'weekly-trips');
		expect(created).not.toBeNull();
		expect(output).toMatchObject({ success: true, id: 'weekly-trips', story_id: created!.id });
		expect(renderToMarkdown(StoryOutput({ output: output as StoryModelOutput }))).toContain(
			'Story version saved. Visual rendering has not been verified by this tool.',
		);
	});

	it('creates no story when filing it in its private folder fails', async () => {
		onTestFinished(failInsertsInto(db, 'story_folder_item'));

		await expect(createStory('Unfiled trips')).rejects.toThrow('disk full');

		expect(await getStoryByChatAndSlug(CHAT_ID, 'unfiled-trips')).toBeNull();
	});

	it('points a second story with the same title to the existing one by its id', async () => {
		const existing = await getStoryByChatAndSlug(CHAT_ID, 'weekly-trips');

		const output = await createStory('Weekly Trips');

		expect(output).toMatchObject({ success: false, error: expect.stringContaining(`id "${existing!.id}"`) });
	});

	it('reports what the dbt Charts boards of the story draw', async () => {
		const reportStoryBoards = vi
			.spyOn(dbtCharts, 'reportStoryBoards')
			.mockResolvedValue(['3 rows | revenue: 10–20']);
		const code = '```dbt-charts\ntitle: Revenue\n```';

		const output = await createStory('Revenue board', code);

		expect(reportStoryBoards).toHaveBeenCalledWith(expect.objectContaining({ userId: USER_ID }), code);
		expect(output).toMatchObject({ success: true, board_reports: ['3 rows | revenue: 10–20'] });
		expect(renderToMarkdown(StoryOutput({ output: output as StoryModelOutput }))).toContain(
			'dbt Charts board 1 — fix any error it reports before considering this story complete:\n\n3 rows | revenue: 10–20',
		);
	});

	it('tells the agent how many Markdown tables are not linked to a query, outside code', async () => {
		const code = [
			'| Region | Revenue |',
			'| --- | ---: |',
			'| EU | 3 |',
			'',
			'```',
			'| a |',
			'|---|',
			'```',
			'',
			'<table query_id="query_1" />',
		].join('\n');

		const output = await createStory('Unlinked tables', code);

		expect(output).toMatchObject({ success: true, unlinked_tables: 1 });
		expect(renderToMarkdown(StoryOutput({ output: output as StoryModelOutput }))).toContain(
			'holds 1 Markdown table(s) not linked to a query',
		);
	});

	it('reports no unlinked table for a story drawn from queries', async () => {
		const output = await createStory('Linked tables', '# Revenue\n\n---\n\n<table query_id="query_1" />');

		expect(output).not.toHaveProperty('unlinked_tables');
	});

	it('tells the agent when the boards of a saved story could not be checked', async () => {
		vi.spyOn(dbtCharts, 'reportStoryBoards').mockRejectedValue(new Error('fetch failed'));

		const output = await createStory('Unchecked board', '```dbt-charts\ntitle: Revenue\n```');

		expect(output).toMatchObject({
			success: true,
			board_reports: [expect.stringContaining('could not be checked: fetch failed')],
		});
	});

	it('reports a chart that uses a column its query does not return', async () => {
		const queryResults = new Map([
			[
				'query_rev',
				{ columns: ['month', 'revenue'], data: [{ month: 'Jan', revenue: 10 }], sqlQuery: 'select 1' },
			],
		]);

		const output = await createStory(
			'Monthly revenue',
			'<chart query_id="query_rev" chart_type="bar" x_axis_key="month" data_key="revnue" title="Revenue" />',
			queryResults,
		);

		expect(output).toMatchObject({
			success: true,
			render_errors: [
				'Chart "Revenue" uses "revnue", which query "query_rev" does not return. Its columns: month, revenue.',
			],
		});
	});

	it('reports the latest refresh failure with secrets redacted', async () => {
		const created = await createStory('Broken refresh');
		await db.insert(s.activity).values({
			projectId: PROJECT_ID,
			storyId: created.story_id as string,
			type: 'story.refreshed',
			status: 'failed',
			errorMessage: 'password=hunter2',
			payload: {
				queriesRefreshed: 0,
				steps: [{ id: 'query_orders', kind: 'query', status: 'failed', durationMs: 10, error: 'token=abc123' }],
			},
		});

		const output = await checkStory(created.story_id as string);

		expect(output).toMatchObject({
			success: true,
			refresh_errors: ['password=***', 'query "query_orders": token=***'],
		});
		expect(renderToMarkdown(StoryOutput({ output: output as StoryModelOutput }))).toContain(
			'Latest story refresh errors — fix the referenced queries before considering the story complete',
		);
	});

	it('links an image attached in the conversation to the story that shows it', async () => {
		const output = await createStory('Attached logo', `![Logo](attachment://${CHAT_IMAGE_ID})`);

		expect(output).toMatchObject({ success: true });
		const links = await db
			.select()
			.from(s.storyImage)
			.where(eq(s.storyImage.storyId, output.story_id as string));
		expect(links.map((link) => link.imageId)).toEqual([CHAT_IMAGE_ID]);
	});

	it.each([
		['an image attached in another conversation', `![Logo](attachment://${OTHER_CHAT_IMAGE_ID})`],
		['a bucket nao cannot read', '![Logo](gs://private-bucket/logo.png)'],
		['a website that is not a readable source', '![Logo](https://tracker.example.com/pixel.png)'],
	])('creates no story that shows %s', async (_case, code) => {
		const output = await createStory('Hidden logo', code);

		expect(output).toMatchObject({ success: false });
		expect(await getStoryByChatAndSlug(CHAT_ID, 'hidden-logo')).toBeNull();
	});

	it('checks a story against the rows saved with it, not the queries of the chat that checks it', async () => {
		const created = await createStory(
			'Asked revenue',
			'<chart query_id="query_ask" chart_type="bar" x_axis_key="month" data_key="revenue" title="Revenue" />',
		);
		await db.insert(s.storyDataCache).values({
			storyId: created.story_id as string,
			queryData: { query_ask: { columns: ['month', 'revenue'], data: [{ month: 'Jan', revenue: 10 }] } },
		});

		const output = await checkStory(created.story_id as string);

		expect(output).toMatchObject({ success: true });
		expect(output).not.toHaveProperty('template_warnings');
	});
});

describe('story create from an inline page', () => {
	const PAGE_CODE = 'export default () => <p>Trips</p>;';

	beforeAll(async () => {
		vi.spyOn(storyMount, 'customStoryAuthoringError').mockReturnValue(null);
		await db.insert(s.chatMessage).values({ id: 'page-message', chatId: CHAT_ID, role: 'assistant' });
		await db.insert(s.messagePart).values({
			messageId: 'page-message',
			order: 0,
			type: 'tool-page_render',
			toolName: 'page_render',
			toolCallId: 'page-call',
			toolState: 'output-available',
			toolInput: { title: 'Trips page', preview_id: 'preview-1' },
			toolOutput: { _version: '1', errors: [], code: PAGE_CODE },
		} as typeof s.messagePart.$inferInsert);
	});

	afterAll(() => {
		vi.restoreAllMocks();
	});

	it.each([
		{ page: 'preview-1', expected: { success: true, format: 'custom', files: ['app.jsx'] } },
		{ page: 'preview-unknown', expected: { success: false, error: expect.stringContaining('preview-unknown') } },
	])('creates a story only from a page of the chat ($page)', async ({ page, expected }) => {
		const output = await createStoryFromPage(`Trips from ${page}`, page);

		expect(output).toMatchObject(expected);
	});

	it('drafts the app.jsx of the page', async () => {
		await createStoryFromPage('Saved trips page', 'preview-1');

		const created = await getStoryByChatAndSlug(CHAT_ID, 'saved-trips-page');
		expect(await listDraftFiles(created!.id)).toEqual([
			expect.objectContaining({ path: 'app.jsx', content: `${PAGE_CODE}\n` }),
		]);
	});
});

function createStoryFromPage(title: string, page: string) {
	const tool = storyTool as Tool<{ action: 'create'; title: string; page: string }, Record<string, unknown>>;
	return executeTool(
		tool,
		{ action: 'create', title, page },
		createToolContext({ chatId: CHAT_ID, userId: USER_ID, projectId: PROJECT_ID }),
	);
}

function createStory(title: string, code = `# ${title}\n`, queryResults: ToolContext['queryResults'] = new Map()) {
	const tool = storyTool as Tool<{ action: 'create'; title: string; code: string }, Record<string, unknown>>;
	return executeTool(
		tool,
		{ action: 'create', title, code },
		createToolContext({
			chatId: CHAT_ID,
			userId: USER_ID,
			projectId: PROJECT_ID,
			userGroupFeatures: ['storyCreation'],
			queryResults,
		}),
	);
}

function checkStory(id: string) {
	const tool = storyTool as Tool<{ action: 'check'; id: string }, Record<string, unknown>>;
	return executeTool(
		tool,
		{ action: 'check', id },
		createToolContext({
			chatId: CHAT_ID,
			userId: USER_ID,
			projectId: PROJECT_ID,
			userGroupFeatures: ['storyCreation'],
		}),
	);
}

async function seed() {
	await db.insert(s.user).values({ id: USER_ID, name: 'Owner', email: 'story-tool@example.com' });
	await db.insert(s.project).values({ id: PROJECT_ID, name: 'Stories', type: 'local', path: '/tmp/stories' });
	await db.insert(s.chat).values([
		{ id: CHAT_ID, userId: USER_ID, projectId: PROJECT_ID, title: 'Trips' },
		{ id: OTHER_CHAT_ID, userId: USER_ID, projectId: PROJECT_ID, title: 'Other' },
	]);
	await attachImage(CHAT_ID, CHAT_IMAGE_ID);
	await attachImage(OTHER_CHAT_ID, OTHER_CHAT_IMAGE_ID);
}

async function attachImage(chatId: string, imageId: string) {
	await db.insert(s.messageImage).values({ id: imageId, data: 'iVBORw0KGgo=', mediaType: 'image/png' });
	await db.insert(s.chatMessage).values({ id: `message-${imageId}`, chatId, role: 'user' });
	await db.insert(s.messagePart).values({
		id: `part-${imageId}`,
		messageId: `message-${imageId}`,
		order: 0,
		type: 'file',
		mediaType: 'image/png',
		imageId,
	});
}
