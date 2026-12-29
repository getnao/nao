import { describe, expect, it } from 'vitest';
import { SHARED_WITH_ME_FOLDER_ID } from '@nao/shared';
import type { MentionOption } from 'prompt-mentions';
import type { ReferenceMentionSources, ReferenceableStory, StoryFolder } from '@/lib/reference-mention-menu';
import {
	buildReferenceMentionMenu,
	CHARTS_ROOT_ID,
	FILES_ROOT_ID,
	QUERIES_ROOT_ID,
	STORIES_ROOT_ID,
	TABLES_ROOT_ID,
} from '@/lib/reference-mention-menu';

describe('buildReferenceMentionMenu', () => {
	it('lists quick picks, then the Stories and Tables roots', () => {
		const { browseOptions } = buildReferenceMentionMenu(sources());

		expect(browseOptions.map((option) => option.id)).toEqual([
			'story:pinned',
			'story:nested',
			'story:root',
			'__divider__',
			STORIES_ROOT_ID,
			TABLES_ROOT_ID,
		]);
	});

	it('leads the quick picks with the most viewed stories of the week', () => {
		const { browseOptions } = buildReferenceMentionMenu({
			...sources(),
			mostViewedStories: [story('root', 'Root'), story('popular', 'Popular')],
		});

		expect(browseOptions.slice(0, 3).map((option) => option.id)).toEqual([
			'story:root',
			'story:popular',
			'story:pinned',
		]);
	});

	it('nests stories in their folders, system folders first, and keeps empty folders without a submenu', () => {
		const storiesRoot = rootOf(buildReferenceMentionMenu(sources()), STORIES_ROOT_ID);

		expect(tree(storiesRoot.children)).toEqual([
			{ id: 'story-folder:private', children: [{ id: 'story:pinned' }] },
			{ id: 'story-folder:finance', children: [{ id: 'story-folder:kpis', children: [{ id: 'story:nested' }] }] },
			{ id: 'story-folder:marketing' },
			{ id: 'story:root' },
		]);
	});

	it('files a shared story in its folder when the user sees it, in "Shared with me" otherwise', () => {
		const base = sources();
		const storiesRoot = rootOf(
			buildReferenceMentionMenu({
				...base,
				stories: [
					{ ...story('team', 'Team'), isSharedWithMe: true },
					{ ...story('hidden', 'Hidden'), isSharedWithMe: true },
				],
				folders: [
					folder(SHARED_WITH_ME_FOLDER_ID, 'Shared with me', null, { systemType: 'shared_with_me' }),
					folder('sales', 'Sales'),
				],
				folderItems: [
					{ storyId: 'team', folderId: 'sales' },
					{ storyId: 'hidden', folderId: 'someone-else-private' },
				],
			}),
			STORIES_ROOT_ID,
		);

		expect(tree(storiesRoot.children)).toEqual([
			{ id: `story-folder:${SHARED_WITH_ME_FOLDER_ID}`, children: [{ id: 'story:hidden' }] },
			{ id: 'story-folder:sales', children: [{ id: 'story:team' }] },
		]);
	});

	it('searches a flat list of every mentionable item, once', () => {
		const { searchOptions } = buildReferenceMentionMenu(sources());

		expect(tree(searchOptions)).toEqual([
			{ id: 'story:pinned' },
			{ id: 'story:nested' },
			{ id: 'story:root' },
			{ id: 'story-folder:private' },
			{ id: 'story-folder:finance' },
			{ id: 'story-folder:kpis' },
			{ id: 'story-folder:marketing' },
			{ id: 'warehouse.public.orders' },
			{ id: 'warehouse.public.customers' },
			{ id: 'schema:warehouse.public' },
		]);
	});

	it('adds a branch for the charts, queries and files of this chat, each said to come from it', () => {
		const menu = buildReferenceMentionMenu({
			...sources(),
			chatArtifacts: {
				charts: [
					{ id: 'call_chart', toolCallId: 'call_chart', title: 'Revenue', kind: 'bar', isInPage: false },
					{ id: 'call_page:0', toolCallId: 'call_page', title: 'In a page', kind: 'line', isInPage: true },
					{ id: 'call_map', toolCallId: 'call_map', kind: 'map', isInPage: false },
				],
				queries: [
					{ id: 'query_a', title: 'Monthly revenue', columns: ['month'], rowCount: 12, toolCallId: 'call_q' },
				],
				files: [
					{
						path: '/home/churn.xlsx',
						filename: 'churn.xlsx',
						origin: 'created',
						kind: 'document',
						revealTargetId: 'call_write',
					},
					{
						path: '/i/logo',
						filename: 'image-1.png',
						origin: 'uploaded',
						kind: 'image',
						revealTargetId: 'u1:image-0',
					},
				],
			},
		});

		expect(menu.browseOptions.slice(-4).map((option) => option.id)).toEqual([
			TABLES_ROOT_ID,
			CHARTS_ROOT_ID,
			QUERIES_ROOT_ID,
			FILES_ROOT_ID,
		]);
		expect(tree(rootOf(menu, CHARTS_ROOT_ID).children)).toEqual([
			{ id: 'chart:call_chart' },
			{ id: 'chart:call_map' },
		]);
		expect(menu.searchOptions.slice(-5).map((option) => [option.id, option.label])).toEqual([
			['chart:call_chart', 'Revenue'],
			['chart:call_map', 'Untitled map'],
			['query:query_a', 'Monthly revenue'],
			['file:/home/churn.xlsx', 'churn.xlsx'],
			['file:/i/logo', 'image-1.png'],
		]);
		expect(
			['query:query_a', 'file:/home/churn.xlsx'].map((id) => menu.origins.get(id)?.map((node) => node.label)),
		).toEqual([
			['This chat', 'Monthly revenue'],
			['This chat', 'churn.xlsx'],
		]);
	});
});

type TreeNode = { id: string; children?: TreeNode[] };

function tree(options: MentionOption[] = []): TreeNode[] {
	return options.map((option) =>
		option.children ? { id: option.id, children: tree(option.children) } : { id: option.id },
	);
}

function rootOf(menu: ReturnType<typeof buildReferenceMentionMenu>, rootId: string): MentionOption {
	const root = menu.browseOptions.find((option) => option.id === rootId);
	if (!root) {
		throw new Error(`No ${rootId} root`);
	}
	return root;
}

function sources(): ReferenceMentionSources {
	return {
		stories: [story('pinned', 'Pinned'), story('nested', 'Nested'), story('root', 'Root')],
		mostViewedStories: [],
		folders: [
			folder('finance', 'Finance'),
			folder('kpis', 'KPIs', 'finance'),
			folder('marketing', 'Marketing'),
			folder('private', 'My private folder', null, { visibility: 'private', systemType: 'private_folder' }),
		],
		folderItems: [
			{ storyId: 'pinned', folderId: 'private' },
			{ storyId: 'nested', folderId: 'kpis' },
		],
		databaseObjects: [table('orders'), table('customers')],
		chatArtifacts: { charts: [], queries: [], files: [] },
	};
}

function story(storyId: string, title: string): ReferenceableStory {
	return {
		storyId,
		title,
		chatId: null,
		format: 'classic',
		authorName: 'Owner',
		isPinned: false,
		isCertified: false,
		isSharedWithMe: false,
	};
}

function folder(
	id: string,
	name: string,
	parentId: string | null = null,
	overrides: Partial<Pick<StoryFolder, 'visibility' | 'systemType'>> = {},
): StoryFolder {
	return {
		id,
		name,
		parentId,
		ownerId: 'owner',
		projectId: 'project',
		visibility: 'public',
		systemType: null,
		archivedAt: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
		storyCount: 0,
		...overrides,
	} as StoryFolder;
}

function table(name: string) {
	return { type: 'duckdb', database: 'warehouse', schema: 'public', table: name, fqdn: `warehouse.public.${name}` };
}
