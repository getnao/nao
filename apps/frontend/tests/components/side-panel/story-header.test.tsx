// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { openDropdownMenu } from '../../helpers/dropdown-menu';
import type { StoryHeaderProps } from '@/components/side-panel/story-header';
import type { StoryViewMode } from '@/components/side-panel/story-viewer.types';
import { StoryHeader } from '@/components/side-panel/story-header';
import { TooltipProvider } from '@/components/ui/tooltip';

type ClassicStoryHeaderProps = Extract<StoryHeaderProps, { viewMode: StoryViewMode }>;

const { favoritesQuery, mentionedStories, movableStory } = vi.hoisted(() => ({
	favoritesQuery: { data: undefined as { storyIds: string[] } | undefined },
	movableStory: { value: undefined as { storyId: string; isOwner: boolean } | undefined },
	mentionedStories: {
		value: {
			conversationChatId: null as string | null,
			conversationStories: [] as { id: string; title: string }[],
			stories: [] as { storyId: string; chatId: string; slug: string; title: string }[],
			open: () => {},
			openConversationStory: (() => {}) as (storySlug: string) => void,
		},
	},
}));

vi.mock('@/contexts/mentioned-stories', () => ({
	useMentionedStoriesContext: () => mentionedStories.value,
}));

vi.mock('@tanstack/react-query', () => ({
	useQuery: (options: { queryKey?: string[] }) => {
		switch (options.queryKey?.[0]) {
			case 'favorites':
				return favoritesQuery;
			case 'resolveStory':
				return { data: { isOwner: true, isArchived: false, projectId: 'project-1' } };
			case 'currentProject':
				return { data: { id: 'project-1' } };
			default:
				return { data: undefined };
		}
	},
	useMutation: () => ({ mutate: vi.fn(), isPending: false }),
	useQueryClient: () => ({}),
}));

vi.mock('@/hooks/use-permissions', () => ({
	usePermissions: () => ({ isAdmin: false }),
}));

vi.mock('@/components/editable-story-title', () => ({
	EditableStoryTitle: ({ title }: { title: string }) => <span>{title}</span>,
}));

vi.mock('@/components/story-download', () => ({
	StoryDownloadMenu: () => <div role='menuitem'>Download</div>,
	canDownloadStory: () => true,
}));

vi.mock('@/components/story-page-header', () => ({
	LiveStoryTimestamp: () => null,
	StoryRefreshButton: () => null,
	StoryRefreshStatusBanner: () => null,
}));

vi.mock('@/hooks/use-duplicate-story', () => ({
	useDuplicateStory: () => ({ duplicate: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/use-effective-user-group-features', () => ({
	useEffectiveUserGroupFeatures: () => ({ customStoryCreationEnabled: true }),
}));

vi.mock('@/hooks/use-is-mobile', () => ({
	useIsMobile: () => false,
}));

vi.mock('@/hooks/use-movable-story', () => ({
	useMovableStory: () => movableStory.value,
}));

vi.mock('@/hooks/use-toggle-favorite', () => ({
	useToggleFavorite: () => ({ toggle: vi.fn(), isPending: false }),
}));

vi.mock('@/main', () => ({
	trpc: {
		favorite: {
			list: {
				queryOptions: () => ({ queryKey: ['favorites'] }),
			},
		},
		story: {
			resolve: {
				queryOptions: () => ({ queryKey: ['resolveStory'] }),
			},
			listStories: {
				queryOptions: () => ({ queryKey: ['stories'] }),
			},
			archiveShared: {
				mutationOptions: () => ({}),
			},
			unarchiveShared: {
				mutationOptions: () => ({}),
			},
		},
		project: {
			getCurrent: {
				queryOptions: () => ({ queryKey: ['currentProject'] }),
			},
		},
		monitoring: {
			getStoryUnseen: {
				queryOptions: () => ({ queryKey: ['storyMonitoringUnseen'] }),
			},
		},
		feedback: {
			getStoryFeedback: {
				queryOptions: () => ({ queryKey: ['storyFeedback'] }),
			},
			submitStoryFeedback: {
				mutationOptions: () => ({}),
			},
		},
	},
}));

beforeEach(stubResizeObserver);

afterEach(() => {
	cleanup();
	vi.unstubAllGlobals();
	vi.restoreAllMocks();
});

describe('StoryHeader actions', () => {
	beforeEach(() => {
		favoritesQuery.data = undefined;
		movableStory.value = undefined;
	});

	it('renders a share button that calls onShare', () => {
		const onShare = vi.fn();
		renderHeader({ onShare });

		fireEvent.click(screen.getByRole('button', { name: 'Share' }));

		expect(onShare).toHaveBeenCalledOnce();
	});

	it('keeps the share arrow icon and highlights it once the story is shared', () => {
		const { container } = renderHeader({ isShared: true });

		expect(container.querySelector('.lucide-upload.text-primary')).not.toBeNull();
		expect(container.querySelector('.lucide-globe')).toBeNull();
	});

	it('disables share while the agent is running', () => {
		renderHeader({ isAgentRunning: true });

		expect(screen.getByRole('button', { name: 'Share' }).hasAttribute('disabled')).toBe(true);
	});

	it('hides share in readonly mode', () => {
		renderHeader({ isReadonlyMode: true });

		expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
	});

	it('lists download, favorite, monitoring, expand, duplicate and archive in the actions menu', () => {
		renderHeader({ storyId: 'story-1' });

		openDropdownMenu('More actions');

		expect(screen.getByRole('menuitem', { name: 'Download' })).toBeDefined();
		expect(screen.getByRole('menuitem', { name: 'Add to favorites' })).toBeDefined();
		expect(screen.getByRole('menuitem', { name: /^Monitoring/ })).toBeDefined();
		expect(screen.getByRole('menuitem', { name: 'Expand' })).toBeDefined();
		expect(screen.getByRole('menuitem', { name: 'Duplicate' })).toBeDefined();
		expect(screen.getByRole('menuitem', { name: 'Archive' })).toBeDefined();
	});

	it.each([
		['can move the story', { storyId: 'story-1', isOwner: true }, 1],
		['cannot move the story', undefined, 0],
	])('offers to move the story to a folder only when the user %s', (_, story, expectedCount) => {
		movableStory.value = story;
		renderHeader({ storyId: 'story-1' });

		openDropdownMenu('More actions');

		expect(screen.queryAllByRole('menuitem', { name: 'Move to folder' })).toHaveLength(expectedCount);
	});

	it.each([
		['can edit the story', {}, 1],
		['reads the story', { isReadonlyMode: true }, 0],
		['waits for someone else to finish editing', { isEditLocked: true }, 0],
	])('offers to rename the story only when the user %s', (_, overrides, expectedCount) => {
		renderHeader({ storyId: 'story-1', ...overrides });

		openDropdownMenu('More actions');

		expect(screen.queryAllByRole('menuitem', { name: 'Rename' })).toHaveLength(expectedCount);
	});

	it('only shows the header star once the story is favorited', () => {
		favoritesQuery.data = { storyIds: ['story-1'] };
		renderHeader({ storyId: 'story-1' });

		expect(screen.getByRole('button', { name: 'Remove from favorites' })).toBeDefined();

		openDropdownMenu('More actions');

		expect(screen.getByRole('menuitem', { name: 'Remove from favorites' })).toBeDefined();
	});

	it('hides the header star when the story is not favorited', () => {
		renderHeader({ storyId: 'story-1' });

		expect(screen.queryByRole('button', { name: 'Remove from favorites' })).toBeNull();
	});

	it('offers to select an element of a classic story to ask about', () => {
		const onSelectingChange = vi.fn();
		renderHeader({ elementSelection: { isSelecting: false, onSelectingChange } });

		fireEvent.click(screen.getByRole('button', { name: 'Select an element to ask about' }));

		expect(onSelectingChange).toHaveBeenCalledWith(true);
	});
});

describe('StoryHeader editing subheader', () => {
	it('shows save controls whenever visual Edit mode is active', () => {
		renderHeader({ viewMode: 'edit' });

		expect(screen.getByText('Editing')).toBeDefined();
		expect(screen.getByRole('button', { name: /save/i })).toBeDefined();
	});

	it('hides save controls in Preview mode when the story is clean', () => {
		renderHeader({ viewMode: 'preview' });

		expect(screen.queryByText('Editing')).toBeNull();
		expect(screen.queryByText('Unsaved changes')).toBeNull();
		expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
	});

	it('keeps save controls for dirty code', () => {
		renderHeader({ viewMode: 'code', isCodeDirty: true });

		expect(screen.getByText('Editing code')).toBeDefined();
		expect(screen.getByRole('button', { name: /save/i })).toBeDefined();
	});

	it('keeps save controls in Preview when the code draft is dirty', () => {
		renderHeader({ viewMode: 'preview', isCodeDirty: true });

		expect(screen.getByText('Unsaved changes')).toBeDefined();
		expect(screen.getByRole('button', { name: /save/i })).toBeDefined();
		expect(screen.getByRole('button', { name: /cancel/i })).toBeDefined();
	});

	it('keeps save controls on App when custom files are unsaved', () => {
		const onSave = vi.fn();
		const onDiscard = vi.fn();
		render(
			<TooltipProvider>
				<StoryHeader
					title='Revenue'
					chatId='chat-1'
					storySlug='revenue'
					allStories={[]}
					onSwitchStory={vi.fn()}
					viewMode='app'
					onViewModeChange={vi.fn()}
					unsavedFiles={{ count: 1, onSave, onDiscard }}
					currentVersion={1}
					versions={[]}
					onSelectVersion={vi.fn()}
					isViewingLatest
					onRestore={vi.fn()}
					onShare={vi.fn()}
					onOpenAnalytics={vi.fn()}
					onEnlarge={vi.fn()}
					isShared={false}
					isAgentRunning={false}
					isStoryUpdating={false}
					isReadonlyMode={false}
					isLive={false}
					isRefreshing={false}
					isLiveUpdating={false}
					onRefreshData={vi.fn()}
					onOpenLiveSettings={vi.fn()}
					onClose={vi.fn()}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByText('1 unsaved file')).toBeDefined();
		fireEvent.click(screen.getByRole('button', { name: /save & publish/i }));
		fireEvent.click(screen.getByRole('button', { name: /discard/i }));

		expect(onSave).toHaveBeenCalledOnce();
		expect(onDiscard).toHaveBeenCalledOnce();
	});
});

describe('StoryHeader live story hint', () => {
	const HINT_TITLE = 'Keep this story up to date';

	beforeEach(() => localStorage.clear());

	it.each([
		['the story is already live', { isLive: true }],
		['the story is a readonly replay', { isReadonlyMode: true, isReplay: true }],
		['the agent is still writing it', { isAgentRunning: true }],
	])('does not point to live mode when %s', (_, overrides) => {
		renderHeader({ storyId: 'story-1', ...overrides });

		expect(screen.queryByText(HINT_TITLE)).toBeNull();
	});

	it('opens the live settings from the hint and never hints that story again', () => {
		const onOpenLiveSettings = vi.fn();
		renderHeader({ storyId: 'story-1', onOpenLiveSettings });

		fireEvent.click(screen.getByRole('button', { name: 'Set up' }));
		cleanup();
		renderHeader({ storyId: 'story-1' });

		expect(onOpenLiveSettings).toHaveBeenCalledOnce();
		expect(screen.queryByText(HINT_TITLE)).toBeNull();
	});

	it('hints a story once, even when the panel closes without an answer', () => {
		renderHeader({ storyId: 'story-1' });
		expect(screen.getByText(HINT_TITLE)).toBeDefined();
		cleanup();

		renderHeader({ storyId: 'story-1' });

		expect(screen.queryByText(HINT_TITLE)).toBeNull();
	});

	it('still shows the hint when the browser refuses to store it', () => {
		vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => {
			throw new DOMException('Quota exceeded', 'QuotaExceededError');
		});

		renderHeader({ storyId: 'story-1' });

		expect(screen.getByText(HINT_TITLE)).toBeDefined();
	});

	it('stops hinting once three stories were hinted', () => {
		for (const storyId of ['story-1', 'story-2', 'story-3']) {
			renderHeader({ storyId });
			fireEvent.click(screen.getByRole('button', { name: 'Got it' }));
			cleanup();
		}

		renderHeader({ storyId: 'story-4' });

		expect(screen.queryByText(HINT_TITLE)).toBeNull();
	});
});

describe('StoryHeader story switcher', () => {
	afterEach(cleanup);

	it('lists the conversation stories when viewing a mentioned story from another chat', () => {
		const openConversationStory = vi.fn();
		mentionedStories.value = {
			conversationChatId: 'chat-1',
			conversationStories: [{ id: 'churn', title: 'Churn' }],
			stories: [{ storyId: 'story-2', chatId: 'chat-2', slug: 'revenue', title: 'Revenue' }],
			open: vi.fn(),
			openConversationStory,
		};
		renderHeader({ chatId: 'chat-2' });

		fireEvent.pointerDown(screen.getByRole('button', { name: 'Switch story' }), { button: 0, ctrlKey: false });

		expect(screen.queryByRole('menuitem', { name: 'Revenue' })).toBeNull();

		fireEvent.click(screen.getByRole('menuitem', { name: 'Churn' }));

		expect(openConversationStory).toHaveBeenCalledWith('churn');
	});
});

function renderHeader(overrides: Partial<ClassicStoryHeaderProps>) {
	const props: ClassicStoryHeaderProps = {
		title: 'Revenue',
		chatId: 'chat-1',
		storySlug: 'revenue',
		allStories: [],
		onSwitchStory: vi.fn(),
		viewMode: 'preview',
		onViewModeChange: vi.fn(),
		currentVersion: 1,
		versions: [],
		onSelectVersion: vi.fn(),
		isViewingLatest: true,
		onRestore: vi.fn(),
		onSave: vi.fn(),
		onCancel: vi.fn(),
		onShare: vi.fn(),
		onOpenAnalytics: vi.fn(),
		onEnlarge: vi.fn(),
		isShared: false,
		isAgentRunning: false,
		isStoryUpdating: false,
		isReadonlyMode: false,
		isLive: false,
		isRefreshing: false,
		isLiveUpdating: false,
		onRefreshData: vi.fn(),
		onOpenLiveSettings: vi.fn(),
		onClose: vi.fn(),
		...overrides,
	};

	return render(
		<TooltipProvider>
			<StoryHeader {...props} />
		</TooltipProvider>,
	);
}
