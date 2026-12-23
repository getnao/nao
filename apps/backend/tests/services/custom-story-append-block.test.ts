import '../../src/env';

import { eq } from 'drizzle-orm';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as storyQueries from '../../src/queries/story.queries';
import * as storyFileQueries from '../../src/queries/story-file.queries';
import {
	appendClassicStoryImage,
	appendCustomStoryBlock,
	appendCustomStoryImage,
	previewCustomStoryFiles,
	saveCustomStoryFiles,
	StoryBlockEditError,
} from '../../src/services/story-block-edit';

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
			).resolves.toEqual({ version: 2 });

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
