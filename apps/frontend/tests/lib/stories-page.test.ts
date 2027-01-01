import { describe, expect, it } from 'vitest';

import type { FolderItem, FolderShareAudience, StoriesFilters, StoryItem } from '@/lib/stories-page';
import {
	buildBoardFileItems,
	buildCurrentLevelEntries,
	DEFAULT_FILTERS,
	DEFAULT_SORT,
	filterStories,
	listFittingFolders,
	pickDefaultFolderId,
} from '@/lib/stories-page';

const BOARD_FILE = {
	path: 'repos/shop/charts/revenue.yml',
	title: 'Revenue',
	notes: 'Monthly revenue',
	chartTypes: ['line', 'table'],
	updatedAt: '2026-11-30T08:00:00Z',
};

describe('stories library filters', () => {
	const items = [
		buildStory({ storyId: 'live-custom', isLive: true, format: 'custom', creationSource: 'mcp' }),
		buildStory({ storyId: 'favorite', isFavorited: true, creationSource: 'slack' }),
		buildStory({
			storyId: 'shared-by-me',
			sharing: { visibility: 'project', sharedWithCount: 0, sharedWithGroupCount: 0, isPinned: false },
		}),
		buildStory({ storyId: 'shared-with-me', kind: 'shared-with-me', isShared: true }),
		...buildBoardFileItems([BOARD_FILE]),
	];

	it.each<[Partial<StoriesFilters>, string[]]>([
		[{ liveOnly: true }, ['live-custom']],
		[{ favoritesOnly: true }, ['favorite']],
		[{ sharedOnly: true }, ['shared-by-me', 'shared-with-me']],
		[{ format: 'custom' }, ['live-custom']],
		[{ format: 'classic' }, ['favorite', 'shared-by-me', 'shared-with-me']],
		[{ format: 'dbt-charts' }, ['board-file:repos/shop/charts/revenue.yml']],
		[{ owner: 'me' }, ['live-custom', 'favorite', 'shared-by-me']],
		[{ owner: 'others' }, ['shared-with-me']],
		[{ sharedOnly: true, owner: 'me' }, ['shared-by-me']],
		[{ source: 'mcp' }, ['live-custom']],
		[{ source: 'slack' }, ['favorite']],
		[{ source: 'chat' }, ['shared-by-me', 'shared-with-me']],
	])('keeps only stories matching %o', (filters, expectedIds) => {
		const result = filterStories(items, '', { ...DEFAULT_FILTERS, ...filters });

		expect(result.map((item) => item.storyId)).toEqual(expectedIds);
	});

	it('sorts results by analytics views', () => {
		const viewedItems = [
			buildStory({ storyId: 'few', viewCount: 2 }),
			buildStory({ storyId: 'many', viewCount: 40 }),
			buildStory({ storyId: 'none', viewCount: 0 }),
		];

		const { entries } = buildCurrentLevelEntries({
			items: viewedItems,
			folders: [],
			currentFolderId: null,
			sort: { field: 'views', direction: 'desc' },
			currentUserName: 'Me',
		});

		expect(entries.map((entry) => (entry.kind === 'story' ? entry.story.storyId : entry.folder.id))).toEqual([
			'many',
			'few',
			'none',
		]);
	});
});

describe('board files', () => {
	it('lists a board file as a story of its folder that opens the board page', () => {
		const [item] = buildBoardFileItems([BOARD_FILE]);

		expect(item).toMatchObject({
			title: 'Revenue',
			author: 'repos/shop/charts',
			kind: 'board-file',
			folderId: null,
			link: { to: '/stories/board', search: { path: 'repos/shop/charts/revenue.yml' } },
		});
		expect(item.updatedAt).toEqual(new Date('2026-11-30T08:00:00Z'));
		expect(item.summary.segments).toEqual([
			{ type: 'text', content: 'Monthly revenue' },
			{ type: 'chart', chartType: 'line', title: '' },
			{ type: 'chart', chartType: 'bar', title: '' },
		]);
	});
});

describe('story folder for a share', () => {
	const tree = [
		buildFolder('private', { visibility: 'private', systemType: 'private_folder' }),
		buildFolder('open'),
		buildFolder('sales', { teamGroupIds: ['sales-group'] }),
		buildFolder('sales-emea', { parentId: 'sales', teamGroupIds: ['sales-group'] }),
		buildFolder('board', { teamGroupIds: ['board-group', 'sales-group'] }),
	];
	const project: FolderShareAudience = { visibility: 'project', groupIds: [] };
	const sales: FolderShareAudience = { visibility: 'specific', groupIds: ['sales-group'] };
	const people: FolderShareAudience = { visibility: 'specific', groupIds: [] };

	it.each<[string, FolderShareAudience, (string | null)[], (string | null)[], string | null]>([
		['the project', project, [null, 'open'], ['private', 'sales'], null],
		['a group', sales, ['private', 'sales', 'sales-emea'], ['board', 'sales-emea'], 'sales-emea'],
		['people only', people, ['private'], ['sales'], 'private'],
	])(
		'offers folders that fit a share with %s, preferring the first one that fits',
		(_, share, fitting, preferred, picked) => {
			const options = listFittingFolders(tree, share);

			expect(options.map((option) => option.id)).toEqual(fitting);
			expect(pickDefaultFolderId(options, tree, preferred)).toBe(picked);
		},
	);

	it('lists a story shared through a team folder in that folder, not in "Shared with me"', () => {
		const items = [
			buildStory({ storyId: 'in-team-folder', kind: 'shared-with-me', folderId: 'sales' }),
			buildStory({ storyId: 'loose', kind: 'shared-with-me' }),
		];
		const entriesIn = (currentFolderId: string) =>
			buildCurrentLevelEntries({
				items,
				folders: tree,
				currentFolderId,
				sort: DEFAULT_SORT,
				currentUserName: 'Me',
			}).entries.map((entry) => (entry.kind === 'story' ? entry.story.storyId : entry.folder.id));

		expect(entriesIn('sales')).toContain('in-team-folder');
		expect(entriesIn('__shared_with_me__')).toEqual(['loose']);
	});
});

function buildFolder(id: string, overrides: Partial<FolderItem> = {}): FolderItem {
	return {
		id,
		name: id,
		parentId: null,
		ownerId: 'owner',
		projectId: 'project',
		visibility: 'public',
		systemType: null,
		archivedAt: null,
		createdAt: new Date(0),
		updatedAt: new Date(0),
		storyCount: 0,
		teamGroupIds: [],
		teamGroupNames: [],
		...overrides,
	} as FolderItem;
}

function buildStory(overrides: Partial<StoryItem> & { storyId: string }): StoryItem {
	return {
		title: overrides.storyId,
		createdAt: new Date('2026-01-01'),
		updatedAt: new Date('2026-01-01'),
		author: 'Me',
		kind: 'own',
		summary: { segments: [] },
		kpiPreviewData: null,
		canShowThumbnail: true,
		format: 'classic',
		creationSource: 'chat',
		version: 1,
		isLive: false,
		isCertified: false,
		certifiedByName: null,
		isPinned: false,
		isFavorited: false,
		sharing: null,
		isShared: false,
		viewCount: 0,
		folderId: null,
		isInPrivateContext: false,
		link: { to: '/stories/$storyId', params: { storyId: overrides.storyId } },
		...overrides,
	};
}
