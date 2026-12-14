import '../../src/env';

import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as storyFileQueries from '../../src/queries/story-file.queries';
import {
	appendCustomStoryBlock,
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

		it('leaves the story alone while the agent has unpublished changes', async () => {
			await storyFileQueries.writeDraftFile(STORY_ID, { path: 'app.jsx', content: `${APP_SOURCE}\n// wip\n` });

			await expect(appendChart()).rejects.toBeInstanceOf(StoryBlockEditError);
			expect(await db.select().from(s.storyVersion)).toHaveLength(1);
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

	it('refuses to save files that show an image from a source the project does not allow', async () => {
		const content = APP_SOURCE.replace('<main>', '<main>\n      <Image src="https://blocked.example/logo.png" />');

		await expect(
			saveCustomStoryFiles({
				chatId: 'chat-1',
				authorId: 'user-1',
				storySlug: 'revenue',
				versionNumber: 1,
				files: [{ path: 'app.jsx', content }],
			}),
		).rejects.toThrow('https://blocked.example/logo.png');
		expect(await db.select().from(s.storyVersion)).toHaveLength(1);
	});
});

function appendChart() {
	return appendCustomStoryBlock({
		chatId: 'chat-1',
		authorId: 'user-1',
		storySlug: 'revenue',
		versionNumber: 1,
		block: PLUGIN_CHART,
	});
}

async function latestVersionId(): Promise<string> {
	const versions = await db.select().from(s.storyVersion);
	return versions.reduce((latest, version) => (version.version > latest.version ? version : latest)).id;
}
