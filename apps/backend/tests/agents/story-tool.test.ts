import '../../src/env';

import type { Tool } from 'ai';
import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import storyTool, { buildStoryToolDescription } from '../../src/agents/tools/story';
import { type StoryModelOutput, StoryOutput } from '../../src/components/tool-outputs/story';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { renderToMarkdown } from '../../src/lib/markdown';
import { upsertMessage } from '../../src/queries/chat.queries';
import { getStoryByChatAndSlug } from '../../src/queries/story.queries';
import * as dbtCharts from '../../src/services/dbt-charts.service';
import type { UIMessagePart } from '../../src/types/chat';
import { failInsertsInto } from '../helpers/in-memory-db';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'story-tool-project';
const USER_ID = 'story-tool-user';
const CHAT_ID = 'story-tool-chat';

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
	beforeAll(seed);

	afterAll(() => {
		db.$client.close();
	});

	it('names the story after its title and returns its id', async () => {
		const output = await createStory('Weekly trips');

		const created = await getStoryByChatAndSlug(CHAT_ID, 'weekly-trips');
		expect(created).not.toBeNull();
		expect(output).toMatchObject({ success: true, id: 'weekly-trips', story_id: created!.id });
	});

	it('creates no story when filing it in its private folder fails', async () => {
		onTestFinished(failInsertsInto(db, 'story_folder_item'));

		await expect(createStory('Unfiled trips')).rejects.toThrow('disk full');

		expect(await getStoryByChatAndSlug(CHAT_ID, 'unfiled-trips')).toBeNull();
	});

	it('links a markdown table that copies a query of the chat to it, keeping its order, but not one in a code example', async () => {
		await upsertMessage({
			id: 'trips-query-turn',
			chatId: CHAT_ID,
			role: 'assistant',
			parts: [
				{
					type: 'tool-execute_sql',
					toolCallId: 'call_trips',
					state: 'output-available',
					input: { sql_query: 'select city, trips from trips' },
					output: {
						id: 'query_trips',
						columns: ['city', 'trips'],
						data: [
							{ city: 'Paris', trips: 120 },
							{ city: 'Lyon', trips: 80 },
						],
						row_count: 2,
					},
				} as UIMessagePart,
			],
		});
		const markdown = ['| City | Trips |', '|---|---|', '| Lyon | 80 |', '| Paris | 120 |'].join('\n');
		const example = ['```md', markdown, '```'].join('\n');

		const output = await createStory('Trips by city', `# Trips\n\n${markdown}\n\n${example}\n`);

		expect(output.code).toBe(`# Trips\n\n<table query_id="query_trips" sort="city:asc" />\n\n${example}\n`);
	});

	it('leaves a markdown table as written when the chat only kept the first rows of its query', async () => {
		const rides = Array.from({ length: 101 }, (_, index) => ({ day: index + 1, rides: index * 10 }));
		await upsertMessage({
			id: 'rides-query-turn',
			chatId: CHAT_ID,
			role: 'assistant',
			parts: [
				{
					type: 'tool-execute_sql',
					toolCallId: 'call_rides',
					state: 'output-available',
					input: { sql_query: 'select day, rides from rides' },
					output: { id: 'query_rides', columns: ['day', 'rides'], data: rides, row_count: rides.length },
				} as UIMessagePart,
			],
		});
		const markdown = [
			'| Day | Rides |',
			'|---|---|',
			...rides.slice(0, 100).map((row) => `| ${row.day} | ${row.rides} |`),
		].join('\n');

		const output = await createStory('Rides by day', `# Rides\n\n${markdown}\n`);

		expect(output.code).toBe(`# Rides\n\n${markdown}\n`);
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

	it('tells the agent when the boards of a saved story could not be checked', async () => {
		vi.spyOn(dbtCharts, 'reportStoryBoards').mockRejectedValue(new Error('fetch failed'));

		const output = await createStory('Unchecked board', '```dbt-charts\ntitle: Revenue\n```');

		expect(output).toMatchObject({
			success: true,
			board_reports: [expect.stringContaining('could not be checked: fetch failed')],
		});
	});
});

function createStory(title: string, code = `# ${title}\n`) {
	const tool = storyTool as Tool<{ action: 'create'; title: string; code: string }, Record<string, unknown>>;
	return executeTool(
		tool,
		{ action: 'create', title, code },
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
	await db.insert(s.chat).values({ id: CHAT_ID, userId: USER_ID, projectId: PROJECT_ID, title: 'Trips' });
}
