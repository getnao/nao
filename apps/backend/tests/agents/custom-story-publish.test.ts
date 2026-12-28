import '../../src/env';

import type { Tool } from 'ai';
import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

import storyTool from '../../src/agents/tools/story';
import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as storyFileQueries from '../../src/queries/story-file.queries';
import type { ToolContext } from '../../src/types/tools';
import { failInsertsInto } from '../helpers/in-memory-db';
import { createToolContext, executeTool } from '../helpers/tool-context';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../src/services/story-mount', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-mount')>()),
	isCustomStoriesEnabled: () => true,
	customStoryAuthoringError: () => null,
}));

const storyErrors = vi.hoisted(() => ({
	checkCustomStoryRender: vi.fn<() => Promise<string[]>>(),
	getStoryRefreshErrors: vi.fn<() => Promise<string[]>>(),
}));
vi.mock('../../src/services/story-errors', () => storyErrors);

const onBuild = vi.hoisted(() => ({ current: async () => {} }));
vi.mock('../../src/services/story-app-build', () => ({
	buildStoryApp: async () => {
		await onBuild.current();
		return { ok: true, app: { kind: 'react', bundle: 'bundle' }, entry: 'app.tsx' };
	},
}));

const STORY_ID = 'story-1';

describe('publishing a custom story', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'user-1', name: 'User', email: 'user@example.com' });
		await db.insert(s.project).values({
			id: 'project-1',
			name: 'Project',
			type: 'local',
			path: '/tmp/project',
			agentSettings: { readableSources: ['https://cdn.acme.com/brand'] },
		});
		await db.insert(s.chat).values([
			{ id: 'chat-1', projectId: 'project-1', userId: 'user-1', title: 'Chat' },
			{ id: 'chat-elsewhere', projectId: 'project-1', userId: 'user-1', title: 'Another chat' },
		]);
		await db
			.insert(s.story)
			.values({ id: STORY_ID, chatId: 'chat-1', slug: 'revenue', title: 'Revenue', format: 'custom' });
	});

	beforeEach(async () => {
		onBuild.current = async () => {};
		storyErrors.checkCustomStoryRender.mockResolvedValue([]);
		storyErrors.getStoryRefreshErrors.mockResolvedValue([]);
		await db.delete(s.storyVersion);
		await db.delete(s.storyEditLock);
		await db.delete(s.storyDataCache);
		await db.delete(s.storyDraftFile);
		await db.delete(s.storyImage);
		await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: 'export default () => null;' });
	});

	it('publishes the draft it built, with its bundle', async () => {
		const output = await publish();

		expect(output).toMatchObject({ success: true, version: 1 });
		expect(await db.select().from(s.storyBundle)).toHaveLength(1);
		expect(await db.select().from(s.storyFolderItem)).toHaveLength(1);
	});

	it('cuts no new version when the draft has the files of the latest version', async () => {
		await expectPublished();
		const build = vi.fn(async () => {});
		onBuild.current = build;

		const output = await publish();

		expect(output).toMatchObject({
			success: true,
			version: 1,
			message: expect.stringContaining('no new version was published'),
		});
		expect(build).not.toHaveBeenCalled();
		expect(await db.select().from(s.storyVersion)).toHaveLength(1);
	});

	it('saves the queries rerun in another chat into the story chat when its files are unchanged', async () => {
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content: 'export default () => useQueryData("query_revenue").data.length;',
		});
		await expectPublished();
		await db.delete(s.storyEditLock);
		await db.insert(s.chat).values({ id: 'chat-3', projectId: 'project-1', userId: 'user-1', title: 'Question' });
		const queryResults = new Map([
			['query_revenue', { columns: ['revenue'], data: [{ revenue: 42 }], sqlQuery: 'select 42 as revenue' }],
		]);

		const output = await publish(queryResults, 'chat-3');

		expect(output).toMatchObject({ success: true, version: 1 });
		const storyChatParts = await db
			.select({ queryId: s.messagePart.queryId })
			.from(s.messagePart)
			.innerJoin(s.chatMessage, eq(s.chatMessage.id, s.messagePart.messageId))
			.where(eq(s.chatMessage.chatId, 'chat-1'));
		expect(storyChatParts).toContainEqual({ queryId: 'query_revenue' });
	});

	it('returns runtime errors found after publishing', async () => {
		storyErrors.checkCustomStoryRender.mockResolvedValue([
			"Runtime error: Cannot read properties of undefined (reading 'toFixed')",
		]);

		const output = await publish();

		expect(output).toMatchObject({
			success: true,
			render_errors: ["Runtime error: Cannot read properties of undefined (reading 'toFixed')"],
		});
	});

	it('publishes no version when saving its bundle fails', async () => {
		onTestFinished(failInsertsInto(db, 'story_bundle'));

		const output = await publish();

		expect(output).toMatchObject({ success: false, error: expect.stringContaining('disk full') });
		expect(await db.select().from(s.storyVersion)).toEqual([]);
		expect(await db.select().from(s.storyFile)).toEqual([]);
	});

	it('refuses to publish when the draft changes during the build', async () => {
		onBuild.current = async () => {
			await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: 'export default () => 1;' });
		};

		const output = await publish();

		expect(output).toMatchObject({ success: false, error: expect.stringContaining('draft changed') });
		expect(await db.select().from(s.storyVersion)).toEqual([]);
	});

	it.each([
		[
			'an image from a source the project does not allow',
			false,
			'<Image src="https://upload.wikimedia.org/python-logo.svg" alt="" />',
		],
		['an image from an allowed source', true, '<Image src="https://cdn.acme.com/brand/logo.png" alt="" />'],
		[
			'an image without a file extension from a source the project does not allow',
			false,
			'<Image alt="" src="https://images.example.com/photo/123" />',
		],
		[
			'an image link template under a folder the project does not allow',
			false,
			'<Image src={`https://cdn.acme.com/private/${row.key}.png`} alt="" />',
		],
		[
			'an image link template under an allowed folder',
			true,
			'<Image src={`https://cdn.acme.com/brand/${row.key}.png`} alt="" />',
		],
		['a link to a picture', true, '<a href="https://upload.wikimedia.org/python-logo.svg">Original</a>'],
		['a link to a web page', true, '<p>See https://docs.example.com/guide</p>'],
	])('with %s, publishes: %s', async (_case, published, jsx) => {
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content: `export default () => ${jsx};`,
		});

		const output = await publish();

		expect(output).toMatchObject({ success: published });
		expect(await db.select().from(s.storyVersion)).toHaveLength(published ? 1 : 0);
	});

	it.each([
		['the chat that publishes', 'chat-1', true],
		['another chat', 'chat-elsewhere', false],
	])('with an image attached in %s, publishes: %s', async (_case, chatId, published) => {
		const imageId = await attachImage(chatId);
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content: `export default () => <Image src="attachment://${imageId}" alt="" />;`,
		});

		const output = await publish();

		expect(output).toMatchObject({ success: published });
		expect(await db.select({ imageId: s.storyImage.imageId }).from(s.storyImage)).toEqual(
			published ? [{ imageId }] : [],
		);
	});

	it('refuses to publish when a query the story reads returns an image from a source the project does not allow', async () => {
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content:
				'export default () => useQueryData("query_products").data.map((row) => <Image src={row.image} />);',
		});
		const queryResults = new Map([
			[
				'query_products',
				{
					columns: ['image'],
					data: [
						{ image: 'https://cdn.acme.com/brand/logo.png' },
						{ image: 'https://cdn.acme.com/private/secret.jpg' },
					],
				},
			],
		]);

		const output = await publish(queryResults);

		expect(output).toMatchObject({
			success: false,
			error: expect.stringContaining('(https://cdn.acme.com/private/secret.jpg)'),
		});
		expect(await db.select().from(s.storyVersion)).toEqual([]);
	});

	it('refuses to publish from another chat when a query saved in the story chat returns an image from a source the project does not allow', async () => {
		await db.insert(s.chat).values({ id: 'chat-2', projectId: 'project-1', userId: 'user-1', title: 'Other chat' });
		await db.insert(s.chatMessage).values({ id: 'message-products', chatId: 'chat-1', role: 'assistant' });
		await db.insert(s.messagePart).values({
			messageId: 'message-products',
			order: 0,
			type: 'tool-execute_sql',
			toolName: 'execute_sql',
			toolCallId: 'call-products',
			queryId: 'query_products',
			toolState: 'output-available',
			toolInput: { sql_query: 'select image from products' },
			toolOutput: {
				id: 'query_products',
				columns: ['image'],
				data: [{ image: 'https://cdn.acme.com/private/secret.jpg' }],
			},
		} as typeof s.messagePart.$inferInsert);
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content:
				'export default () => useQueryData("query_products").data.map((row) => <Image src={row.image} />);',
		});
		await db.insert(s.storyVersion).values({
			storyId: STORY_ID,
			version: 1,
			code: '',
			action: 'create',
			source: 'assistant',
		});

		const output = await publish(new Map(), 'chat-2');

		expect(output).toMatchObject({
			success: false,
			error: expect.stringContaining('(https://cdn.acme.com/private/secret.jpg)'),
		});
		expect(await db.select().from(s.storyVersion)).toHaveLength(1);
	});

	it('publishes when an image link template could be filled from the rows of a query it never shows', async () => {
		await storyFileQueries.writeDraftFile(STORY_ID, {
			path: 'app.jsx',
			content: [
				'export default () => <>',
				'{useQueryData("query_products").data.map((row) => <Image src={`https://${row.host}/brand/${row.key}.png`} />)}',
				'<Table query="query_totals" />',
				'</>;',
			].join('\n'),
		});
		const queryResults = new Map([
			['query_products', { columns: ['host', 'key'], data: [{ host: 'cdn.acme.com', key: 'logo' }] }],
			['query_totals', { columns: ['host', 'key'], data: [{ host: 'tracker.example.com', key: 'q3' }] }],
		]);

		const output = await publish(queryResults);

		expect(output).toMatchObject({ success: true });
	});

	it('drops only the frozen narratives whose text was revised, so their new prose shows', async () => {
		await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: narrativesApp('Old trend') });
		await expectPublished();
		await db.insert(s.storyDataCache).values({
			storyId: STORY_ID,
			queryData: {},
			querySources: null,
			analysisResults: { summary: 'Frozen summary', trend: 'Frozen trend' },
			cachedAt: new Date(),
		});
		await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: narrativesApp('New trend') });

		await expectPublished();

		const [cache] = await db.select().from(s.storyDataCache);
		expect(cache.analysisResults).toEqual({ summary: 'Frozen summary' });
	});

	it('keeps the frozen narratives when the same files are published again', async () => {
		await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: narrativesApp('Old trend') });
		await expectPublished();
		await db.insert(s.storyDataCache).values({
			storyId: STORY_ID,
			queryData: {},
			querySources: null,
			analysisResults: { summary: 'Frozen summary', trend: 'Frozen trend' },
			cachedAt: new Date(),
		});

		await expectPublished();

		const [cache] = await db.select().from(s.storyDataCache);
		expect(cache.analysisResults).toEqual({ summary: 'Frozen summary', trend: 'Frozen trend' });
	});
});

function publish(queryResults: ToolContext['queryResults'] = new Map(), chatId = 'chat-1') {
	const tool = storyTool as Tool<{ action: 'publish'; id: string }, { success: boolean }>;
	return executeTool(
		tool,
		{ action: 'publish', id: STORY_ID },
		createToolContext({ userGroupFeatures: ['storyCreation', 'customStoryCreation'], queryResults, chatId }),
	);
}

async function attachImage(chatId: string): Promise<string> {
	const imageId = crypto.randomUUID();
	const messageId = crypto.randomUUID();
	await db.insert(s.messageImage).values({ id: imageId, data: 'cG5n', mediaType: 'image/png' });
	await db.insert(s.chatMessage).values({ id: messageId, chatId, role: 'user' });
	await db.insert(s.messagePart).values({ messageId, order: 0, type: 'file', mediaType: 'image/png', imageId });
	return imageId;
}

async function expectPublished() {
	expect(await publish()).toMatchObject({ success: true });
}

function narrativesApp(trendText: string) {
	return [
		"import { Narrative } from '@nao/story-kit';",
		'export default () => (',
		'\t<>',
		'\t\t<Narrative id="summary">Revenue grew</Narrative>',
		`\t\t<Narrative id="trend">${trendText}</Narrative>`,
		'\t</>',
		');',
	].join('\n');
}
