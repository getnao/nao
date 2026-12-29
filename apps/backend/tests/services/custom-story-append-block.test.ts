import '../../src/env';

import { splitCodeIntoSegments } from '@nao/shared/story-segments';
import { parseStoryTabs } from '@nao/shared/story-tabs';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getLatestSqlQueryDataByIds } from '../../src/queries/execute-sql.queries';
import * as storyQueries from '../../src/queries/story.queries';
import * as storyFileQueries from '../../src/queries/story-file.queries';
import {
	appendChatChart,
	appendClassicStoryImage,
	appendCustomStoryBlock,
	appendCustomStoryImage,
	previewCustomStoryFiles,
	saveCustomStoryFiles,
	StoryBlockEditError,
} from '../../src/services/story-block-edit';
import { parseKitSource } from '../../src/utils/story-kit-jsx';

const { buildStoryApp } = vi.hoisted(() => ({
	buildStoryApp: vi.fn(async () => ({
		ok: true as const,
		app: { kind: 'react' as const, bundle: 'bundle' },
		entry: 'app.jsx',
	})),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../src/services/story-app-build', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-app-build')>()),
	buildStoryApp,
}));

vi.mock('../../src/services/custom-story-thumbnail', () => ({ queueCustomStoryThumbnail: () => {} }));

const STORY_ID = 'story-1';
const CLASSIC_STORY_ID = 'story-2';
const CHAT_IMAGE_ID = '6f96ebbc-5a0f-46b3-9d46-a92816f40ea3';
const OTHER_CHAT_IMAGE_ID = '24f83b4c-b9d2-4fe0-a4f9-aedc0bd65994';
const APP_SOURCE = `import { KpiCard } from "@nao/story-kit";

export default function App() {
  return (
    <main>
      <KpiCard queryId="query_1" title="Revenue" />
    </main>
  );
}
`;
const EDITED_SOURCE = APP_SOURCE.replace('Revenue', 'Profit');
const PLUGIN_CHART = {
	component: 'Chart' as const,
	props: { queryId: 'query_2', type: 'ouistiti', title: 'Top customers', xKey: 'customer' },
};
const CHART_CHAT_ID = 'chart-chat';
const TABBED_STORY_ID = 'story-3';
const BAR_CHART_CALL = 'bar-chart-call';
const PLUGIN_CHART_CALL = 'plugin-chart-call';
const ADMIN_CHART_CALL = 'admin-chart-call';
const TABLE_CALL = 'table-call';
const CHART_INPUT = {
	query_id: 'query_orders',
	x_axis_key: 'month',
	x_axis_type: 'category',
	series: [{ data_key: 'orders' }],
	title: 'Orders',
};
const TABBED_CODE = '<tab title="Overview">\n# Overview\n</tab>\n\n<tab title="Details">\n# Details\n</tab>';

describe('custom story file edits', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'user-1', name: 'User', email: 'user@example.com' });
		await db.insert(s.project).values({ id: 'project-1', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values({ id: 'chat-1', projectId: 'project-1', userId: 'user-1', title: 'Chat' });
		await db
			.insert(s.story)
			.values({ id: STORY_ID, chatId: 'chat-1', slug: 'revenue', title: 'Revenue', format: 'custom' });
	});

	beforeEach(async () => {
		buildStoryApp.mockReset();
		buildStoryApp.mockResolvedValue({
			ok: true,
			app: { kind: 'react', bundle: 'bundle' },
			entry: 'app.jsx',
		});
		await db.delete(s.storyVersion);
		await db.delete(s.storyDraftFile);
		await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: APP_SOURCE });
		await storyFileQueries.cutVersionFromDraft({
			storyId: STORY_ID,
			action: 'publish',
			source: 'assistant',
			origin: 'agent',
			authorId: 'user-1',
			sourceChatId: 'chat-1',
		});
	});

	describe('appending a chart to a custom story', () => {
		it('publishes a new version whose layout ends with the chart', async () => {
			const result = await appendChart();

			expect(result).toEqual({ version: 2 });
			const [published] = await storyFileQueries.listVersionFiles(await latestVersionId());
			expect(published.content).toMatch(
				/<KpiCard queryId="query_1" title="Revenue" \/>\s*<Chart\s+queryId="query_2"\s+type="ouistiti"[\s\S]*\/>\s*<\/main>/,
			);
			expect(published.content).toContain('import { KpiCard, Chart } from "@nao/story-kit";');
		});

		it('adds the chart to the component file when the entry only renders that component', async () => {
			const entry =
				'import Report from "./components/Report";\n\nexport default function App() {\n  return <Report />;\n}\n';
			await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: entry });
			await storyFileQueries.writeDraftFile(STORY_ID, { path: 'components/Report.jsx', content: APP_SOURCE });
			await storyFileQueries.cutVersionFromDraft({
				storyId: STORY_ID,
				action: 'update',
				source: 'assistant',
				origin: 'agent',
				authorId: 'user-1',
				sourceChatId: 'chat-1',
			});

			await expect(appendChart(2)).resolves.toEqual({ version: 3 });

			const published = await storyFileQueries.listVersionFiles(await latestVersionId());
			expect(published.find((file) => file.path === 'app.jsx')?.content).toBe(entry);
			expect(published.find((file) => file.path === 'components/Report.jsx')?.content).toMatch(
				/<Chart\s+queryId="query_2"[\s\S]*\/>\s*<\/main>/,
			);
		});

		it('leaves the story alone while the agent has unpublished changes', async () => {
			await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: `${APP_SOURCE}\n// wip\n` });

			await expect(appendChart()).rejects.toBeInstanceOf(StoryBlockEditError);
			expect(await db.select().from(s.storyVersion)).toHaveLength(1);
		});
	});

	describe('appending an image attached in a chat', () => {
		beforeAll(async () => {
			await db.insert(s.chat).values({ id: 'chat-2', projectId: 'project-1', userId: 'user-1', title: 'Other' });
			await db.insert(s.messageImage).values([
				{ id: CHAT_IMAGE_ID, data: 'iVBORw0KGgo=', mediaType: 'image/png' },
				{ id: OTHER_CHAT_IMAGE_ID, data: 'iVBORw0KGgo=', mediaType: 'image/png' },
			]);
			await db.insert(s.chatMessage).values([
				{ id: 'message-1', chatId: 'chat-1', role: 'user' },
				{ id: 'message-2', chatId: 'chat-2', role: 'user' },
			]);
			await db.insert(s.messagePart).values([
				{
					id: 'part-1',
					messageId: 'message-1',
					order: 0,
					type: 'file',
					mediaType: 'image/png',
					imageId: CHAT_IMAGE_ID,
				},
				{
					id: 'part-2',
					messageId: 'message-2',
					order: 0,
					type: 'file',
					mediaType: 'image/png',
					imageId: OTHER_CHAT_IMAGE_ID,
				},
			]);
		});

		it('publishes the image at the end of the layout and links it to the story', async () => {
			await expect(appendImage(CHAT_IMAGE_ID)).resolves.toEqual({ version: 2 });

			const [published] = await storyFileQueries.listVersionFiles(await latestVersionId());
			expect(published.content).toMatch(
				new RegExp(`<Image\\s+src="attachment://${CHAT_IMAGE_ID}"[^>]*/>\\s*</main>`),
			);
			expect(await linkedImageIds()).toEqual([CHAT_IMAGE_ID]);
		});

		it('appends the image to a classic story as markdown and links it to the story', async () => {
			await db.insert(s.story).values({ id: CLASSIC_STORY_ID, chatId: 'chat-1', slug: 'notes', title: 'Notes' });
			await db.insert(s.storyVersion).values({
				storyId: CLASSIC_STORY_ID,
				version: 1,
				code: '# Notes',
				action: 'create',
				source: 'assistant',
			});

			await expect(
				appendClassicStoryImage({
					chatId: 'chat-1',
					authorId: 'user-1',
					storySlug: 'notes',
					sourceChatId: 'chat-1',
					imageId: CHAT_IMAGE_ID,
				}),
			).resolves.toEqual({ version: 2, tabIndex: 0 });

			const latest = await storyQueries.getLatestVersionByChatAndSlug('chat-1', 'notes');
			expect(latest?.code).toMatch(new RegExp(`^# Notes\\s+!\\[[^\\]]+\\]\\(attachment://${CHAT_IMAGE_ID}\\)$`));
			expect(await linkedImageIds(CLASSIC_STORY_ID)).toEqual([CHAT_IMAGE_ID]);
		});

		it('refuses an image attached in another conversation', async () => {
			await expect(appendImage(OTHER_CHAT_IMAGE_ID)).rejects.toBeInstanceOf(StoryBlockEditError);

			expect(await db.select().from(s.storyVersion)).toHaveLength(1);
			expect(await linkedImageIds()).not.toContain(OTHER_CHAT_IMAGE_ID);
		});
	});

	describe('appending a chart shown in a chat', () => {
		const tableQueryId = 'query_table';
		const orderCountKey = 'Orders, total';
		const editedColumns = [{ key: orderCountKey, label: 'Order count' }, { key: 'month' }];

		beforeAll(async () => {
			await db
				.insert(s.chat)
				.values({ id: CHART_CHAT_ID, projectId: 'project-1', userId: 'user-1', title: 'Charts' });
			await insertChatPart(CHART_CHAT_ID, 'sql', ordersQueryPart('query_orders'));
			await insertChatPart(CHART_CHAT_ID, BAR_CHART_CALL, {
				type: 'tool-display_chart',
				toolName: 'display_chart',
				toolInput: { ...CHART_INPUT, chart_type: 'bar' },
			});
			await insertChatPart(CHART_CHAT_ID, PLUGIN_CHART_CALL, {
				type: 'tool-display_chart',
				toolName: 'display_chart',
				toolInput: { ...CHART_INPUT, chart_type: 'ouistiti' },
			});
			await insertChatPart(CHART_CHAT_ID, 'admin-sql', ordersQueryPart('query_admin'), 'admin');
			await insertChatPart(CHART_CHAT_ID, ADMIN_CHART_CALL, {
				type: 'tool-display_chart',
				toolName: 'display_chart',
				toolInput: { ...CHART_INPUT, query_id: 'query_admin', chart_type: 'bar' },
			});
			const tableQuery = ordersQueryPart(tableQueryId);
			await insertChatPart(CHART_CHAT_ID, 'table-sql', {
				...tableQuery,
				toolInput: { sql_query: `select month, count(*) as "${orderCountKey}" from orders group by 1` },
				toolOutput: {
					...tableQuery.toolOutput,
					columns: ['month', orderCountKey],
					data: [{ month: 'Jan', [orderCountKey]: 3 }],
				},
			});
			await insertChatPart(CHART_CHAT_ID, TABLE_CALL, {
				type: 'tool-display_chart',
				toolName: 'display_chart',
				toolInput: {
					chart_type: 'table',
					query_id: tableQueryId,
					columns: editedColumns,
					original_columns: [{ key: 'month' }, { key: orderCountKey }],
				},
			});
			await db
				.insert(s.story)
				.values({ id: TABBED_STORY_ID, chatId: CHART_CHAT_ID, slug: 'orders', title: 'Orders' });
		});

		beforeEach(async () => {
			await db.insert(s.storyVersion).values({
				storyId: TABBED_STORY_ID,
				version: 1,
				code: TABBED_CODE,
				action: 'create',
				source: 'assistant',
			});
		});

		it('adds a chart of another chat to a custom story and brings its query to the story chat', async () => {
			await expect(
				appendChatChart({
					chatId: 'chat-1',
					authorId: 'user-1',
					storySlug: 'revenue',
					sourceChatId: CHART_CHAT_ID,
					toolCallId: BAR_CHART_CALL,
				}),
			).resolves.toEqual({ version: 2 });

			const [published] = await storyFileQueries.listVersionFiles(await latestVersionId());
			expect(published.content).toMatch(
				/<BarChart\s+queryId="query_orders"[^>]*title="Orders"[^>]*\/>\s*<\/main>/,
			);
			expect(await getLatestSqlQueryDataByIds('chat-1', new Set(['query_orders']))).toEqual({
				query_orders: expect.objectContaining({ data: [{ month: 'Jan', orders: 3 }] }),
			});
		});

		it('adds a chart to the tab of a classic story the editor is looking at', async () => {
			await expect(
				appendChatChart({
					chatId: CHART_CHAT_ID,
					authorId: 'user-1',
					storySlug: 'orders',
					sourceChatId: CHART_CHAT_ID,
					toolCallId: BAR_CHART_CALL,
					tabIndex: 0,
				}),
			).resolves.toEqual({ version: 2, tabIndex: 0 });

			const latest = await storyQueries.getLatestVersionByChatAndSlug(CHART_CHAT_ID, 'orders');
			const [overview, details] = parseStoryTabs(latest?.code ?? '') ?? [];
			expect(overview.innerCode).toContain('<chart query_id="query_orders" chart_type="bar"');
			expect(details.innerCode).not.toContain('<chart');
		});

		it.each([
			{ format: 'classic', chatId: CHART_CHAT_ID, storySlug: 'orders' },
			{ format: 'custom', chatId: 'chat-1', storySlug: 'revenue' },
		])('keeps edited table column order and labels in a $format story', async ({ format, chatId, storySlug }) => {
			await appendChatChart({
				chatId,
				authorId: 'user-1',
				storySlug,
				sourceChatId: CHART_CHAT_ID,
				toolCallId: TABLE_CALL,
			});

			if (format === 'classic') {
				const latest = await storyQueries.getLatestVersionByChatAndSlug(chatId, storySlug);
				const table = splitCodeIntoSegments(latest?.code ?? '').find((segment) => segment.type === 'table');
				expect(table?.table).toMatchObject({
					queryId: tableQueryId,
					columns: [orderCountKey, 'month'],
					columnLabels: { [orderCountKey]: 'Order count' },
				});
			} else {
				const [published] = await storyFileQueries.listVersionFiles(await latestVersionId());
				const table = parseKitSource(published.path, published.content)?.elements.find(
					({ component }) => component === 'DataTable',
				);
				expect(table?.attributes.find(({ name }) => name === 'columns')?.value).toEqual(editedColumns);
			}
		});

		it.each([
			['a chart of a conversation it was not shown in', CHART_CHAT_ID, 'orders', 'chat-1', BAR_CHART_CALL],
			['a custom chart in a classic story', CHART_CHAT_ID, 'orders', CHART_CHAT_ID, PLUGIN_CHART_CALL],
			['an admin chart in a story of another conversation', 'chat-1', 'revenue', CHART_CHAT_ID, ADMIN_CHART_CALL],
		])('refuses %s', async (_case, chatId, storySlug, sourceChatId, toolCallId) => {
			const versionsBefore = await db.select().from(s.storyVersion);

			await expect(
				appendChatChart({ chatId, authorId: 'user-1', storySlug, sourceChatId, toolCallId }),
			).rejects.toBeInstanceOf(StoryBlockEditError);
			expect(await db.select().from(s.storyVersion)).toEqual(versionsBefore);
		});

		it('brings the latest rows of a query the story chat already has with the same SQL', async () => {
			const rerun = ordersQueryPart('query_orders');
			await insertChatPart('chat-1', 'stale-sql', ordersQueryPart('query_orders'), undefined, new Date(0));
			await insertChatPart(
				CHART_CHAT_ID,
				'rerun-sql',
				{ ...rerun, toolOutput: { ...rerun.toolOutput, data: [{ month: 'Jan', orders: 5 }] } },
				undefined,
				new Date(Date.now() + 60_000),
			);

			await appendChatChart({
				chatId: 'chat-1',
				authorId: 'user-1',
				storySlug: 'revenue',
				sourceChatId: CHART_CHAT_ID,
				toolCallId: BAR_CHART_CALL,
			});

			expect(await getLatestSqlQueryDataByIds('chat-1', new Set(['query_orders']))).toEqual({
				query_orders: expect.objectContaining({ data: [{ month: 'Jan', orders: 5 }] }),
			});
		});
	});

	describe('previewing custom story files', () => {
		it('builds the edited files without publishing them', async () => {
			const result = await previewCustomStoryFiles({
				chatId: 'chat-1',
				authorId: 'user-1',
				storySlug: 'revenue',
				versionNumber: 1,
				files: [{ path: 'app.jsx', content: EDITED_SOURCE }],
			});

			expect(result).toMatchObject({ success: true, app: { kind: 'react', bundle: 'bundle' } });
			expect(buildStoryApp).toHaveBeenCalledWith([{ path: 'app.jsx', content: EDITED_SOURCE }]);
			expect(await db.select().from(s.storyVersion)).toHaveLength(1);
			expect(await storyFileQueries.listDraftFiles(STORY_ID)).toEqual([
				expect.objectContaining({ path: 'app.jsx', content: APP_SOURCE }),
			]);
		});

		it('returns build errors without touching the draft', async () => {
			buildStoryApp.mockResolvedValue({ ok: false, errors: ['app.jsx:1:1 — broken'] });

			await expect(
				previewCustomStoryFiles({
					chatId: 'chat-1',
					authorId: 'user-1',
					storySlug: 'revenue',
					versionNumber: 1,
					files: [{ path: 'app.jsx', content: EDITED_SOURCE }],
				}),
			).resolves.toEqual({ success: false, buildErrors: ['app.jsx:1:1 — broken'] });
			expect(await db.select().from(s.storyVersion)).toHaveLength(1);
		});

		it('still publishes when the same edits are saved', async () => {
			await expect(
				saveCustomStoryFiles({
					chatId: 'chat-1',
					authorId: 'user-1',
					storySlug: 'revenue',
					versionNumber: 1,
					files: [{ path: 'app.jsx', content: EDITED_SOURCE }],
				}),
			).resolves.toEqual({ success: true, version: 2 });
			expect(await db.select().from(s.storyVersion)).toHaveLength(2);
			const [published] = await storyFileQueries.listVersionFiles(await latestVersionId());
			expect(published.content).toContain('Profit');
		});
	});

	it.each([
		['an image from a source the project does not allow', 'https://blocked.example/logo.png'],
		['an attached image the story does not show yet', `attachment://${OTHER_CHAT_IMAGE_ID}`],
	])('refuses to save files that show %s', async (_case, src) => {
		const content = APP_SOURCE.replace('<main>', `<main>\n      <Image src="${src}" />`);

		await expect(
			saveCustomStoryFiles({
				chatId: 'chat-1',
				authorId: 'user-1',
				storySlug: 'revenue',
				versionNumber: 1,
				files: [{ path: 'app.jsx', content }],
			}),
		).rejects.toThrow(src);
		expect(await db.select().from(s.storyVersion)).toHaveLength(1);
	});
});

function appendChart(versionNumber = 1) {
	return appendCustomStoryBlock({
		chatId: 'chat-1',
		authorId: 'user-1',
		storySlug: 'revenue',
		versionNumber,
		block: PLUGIN_CHART,
	});
}

function appendImage(imageId: string) {
	return appendCustomStoryImage({
		chatId: 'chat-1',
		authorId: 'user-1',
		storySlug: 'revenue',
		sourceChatId: 'chat-1',
		imageId,
	});
}

function ordersQueryPart(queryId: string) {
	return {
		type: 'tool-execute_sql' as const,
		toolName: 'execute_sql',
		queryId,
		toolInput: { sql_query: 'select month, count(*) as orders from orders group by 1' },
		toolOutput: { id: queryId, columns: ['month', 'orders'], data: [{ month: 'Jan', orders: 3 }], row_count: 1 },
	};
}

async function insertChatPart(
	chatId: string,
	toolCallId: string,
	part: Pick<typeof s.messagePart.$inferInsert, 'type' | 'toolName' | 'queryId' | 'toolInput' | 'toolOutput'>,
	source?: typeof s.chatMessage.$inferInsert.source,
	createdAt?: Date,
) {
	const messageId = `${chatId}-${toolCallId}`;
	await db.insert(s.chatMessage).values({ id: messageId, chatId, role: 'assistant', source, createdAt });
	await db.insert(s.messagePart).values({
		messageId,
		order: 0,
		toolCallId,
		toolState: 'output-available',
		...part,
	} as typeof s.messagePart.$inferInsert);
}

async function linkedImageIds(storyId = STORY_ID): Promise<string[]> {
	const rows = await db
		.select({ imageId: s.storyImage.imageId })
		.from(s.storyImage)
		.where(eq(s.storyImage.storyId, storyId));
	return rows.map((row) => row.imageId);
}

async function latestVersionId(): Promise<string> {
	const versions = await db.select().from(s.storyVersion);
	return versions.reduce((latest, version) => (version.version > latest.version ? version : latest)).id;
}
