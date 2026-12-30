// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDropdownMenu } from '../helpers/dropdown-menu';
import type { ComponentProps, ReactNode } from 'react';

import { StoryPageHeader } from '@/components/story-page-header';
import { TooltipProvider } from '@/components/ui/tooltip';
import { StoryPanelHostProvider } from '@/contexts/story-panel-host';
import { setMcpAppSession } from '@/lib/mcp-app-session';

const {
	favoritesQuery,
	resolvedStoryQuery,
	autoFixStatusQuery,
	movableStory,
	submitStoryFeedback,
	archiveStory,
	queryClient,
	historyState,
	historyBack,
	navigate,
	viewport,
} = vi.hoisted(() => ({
	favoritesQuery: { data: undefined as { storyIds: string[] } | undefined },
	resolvedStoryQuery: {
		data: undefined as { isOwner: boolean; isArchived: boolean; projectId: string } | undefined,
	},
	autoFixStatusQuery: { data: null as 'waiting' | 'fixing' | null, refetch: vi.fn() },
	movableStory: { value: undefined as { storyId: string; isOwner: boolean } | undefined },
	submitStoryFeedback: vi.fn(),
	archiveStory: vi.fn(),
	queryClient: { invalidateQueries: vi.fn() },
	historyState: { fromInbox: undefined as { item?: string; review?: string } | undefined },
	historyBack: vi.fn(),
	navigate: vi.fn(),
	viewport: { isMobile: false },
}));

vi.mock('@tanstack/react-router', () => ({
	Link: ({ to, children, className }: { to: string; children: ReactNode; className?: string }) => (
		<a href={to} className={className}>
			{children}
		</a>
	),
	useRouter: () => ({ history: { back: historyBack } }),
	useNavigate: () => navigate,
	useRouterState: ({ select }: { select: (state: { location: { state: typeof historyState } }) => unknown }) =>
		select({ location: { state: historyState } }),
}));

vi.mock('@tanstack/react-query', () => ({
	skipToken: Symbol('skipToken'),
	useQuery: ({ queryKey }: { queryKey?: string }) => {
		if (queryKey === 'story.resolve') {
			return resolvedStoryQuery;
		}
		if (queryKey === 'story.getAutoFixStatus') {
			return autoFixStatusQuery;
		}
		if (queryKey === 'project.getCurrent') {
			return { data: { id: 'project-1' } };
		}
		return favoritesQuery;
	},
	useMutation: ({ procedure }: { procedure?: string }) => ({
		mutate: procedure ? (input: unknown) => archiveStory(procedure, input) : submitStoryFeedback,
		isPending: false,
	}),
	useQueryClient: () => queryClient,
}));

vi.mock('@/components/editable-story-title', () => ({
	EditableStoryTitle: ({ title }: { title: string }) => <span>{title}</span>,
}));

vi.mock('@/components/story-origin-label', () => ({
	StoryOriginLabel: ({ storyId }: { storyId: string }) => <span>origin of {storyId}</span>,
}));

vi.mock('@/components/story-download', () => ({
	StoryDownloadMenu: () => null,
	canDownloadStory: () => true,
}));

vi.mock('@/hooks/use-is-mobile', () => ({
	useIsMobile: () => viewport.isMobile,
}));

vi.mock('@/hooks/use-movable-story', () => ({
	useMovableStory: () => movableStory.value,
}));

vi.mock('@/hooks/use-toggle-favorite', () => ({
	useToggleFavorite: () => ({ toggle: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/use-toggle-story-certification', () => ({
	useToggleStoryCertification: () => ({ toggle: vi.fn(), isPending: false }),
}));

vi.mock('@/hooks/use-permissions', () => ({
	usePermissions: () => ({ isAdmin: false }),
}));

vi.mock('@/main', () => ({
	trpc: {
		favorite: {
			list: {
				queryOptions: () => ({}),
			},
		},
		project: {
			getCurrent: {
				queryOptions: () => ({ queryKey: 'project.getCurrent' }),
			},
		},
		story: {
			getCertification: {
				queryOptions: () => ({}),
			},
			resolve: {
				queryOptions: () => ({ queryKey: 'story.resolve' }),
			},
			getAutoFixStatus: {
				queryOptions: (input: unknown) =>
					typeof input === 'symbol' ? { queryKey: 'skipped' } : { queryKey: 'story.getAutoFixStatus' },
			},
			archiveShared: {
				mutationOptions: () => ({ procedure: 'archiveShared' }),
			},
			unarchiveShared: {
				mutationOptions: () => ({ procedure: 'unarchiveShared' }),
			},
		},
		feedback: {
			getStoryFeedback: {
				queryOptions: () => ({}),
			},
			submitStoryFeedback: {
				mutationOptions: () => ({}),
			},
		},
		monitoring: {
			getStoryUnseen: {
				queryOptions: () => ({}),
			},
		},
	},
}));

afterEach(cleanup);

describe('StoryPageHeader shared-story refresh control', () => {
	it('hides refresh when no refresh capability is provided', () => {
		renderHeader(false, vi.fn());

		expect(screen.queryByRole('button', { name: 'Refresh data' })).toBeNull();
	});

	it('shows refresh when refresh capability is provided', () => {
		const onRefresh = vi.fn();
		renderHeader(true, onRefresh);

		fireEvent.click(screen.getByRole('button', { name: 'Refresh data' }));

		expect(onRefresh).toHaveBeenCalledOnce();
	});
});

describe('StoryPageHeader refresh failure banner', () => {
	it('shows the refresh failure without its full error', () => {
		renderFailedStory(false);

		const alert = screen.getByRole('alert').textContent;
		expect(alert).toContain('Story refresh failed.');
		expect(alert).not.toContain('No output generated.');
	});

	it('announces the retry while a refresh is running', () => {
		renderFailedStory(true);

		expect(screen.queryByRole('alert')).toBeNull();
		expect(screen.getByRole('status').textContent).toContain('Retrying story refresh…');
	});

	it('waits for unsaved files to be saved or discarded before reloading the fixed story', () => {
		queryClient.invalidateQueries.mockClear();
		const renderFixedStory = (autoFix: 'fixing' | null, unsavedCount: number) => {
			autoFixStatusQuery.data = autoFix;
			return (
				<TooltipProvider>
					<StoryPageHeader
						title='Revenue'
						storyId='story-1'
						live={{ isLive: true, lastRefreshFailure: null }}
						viewModeControls={{
							viewMode: 'app',
							onViewModeChange: vi.fn(),
							unsavedFiles: { count: unsavedCount, onSave: vi.fn(), onDiscard: vi.fn() },
						}}
					/>
				</TooltipProvider>
			);
		};
		const { rerender } = render(renderFixedStory('fixing', 0));
		expect(screen.getByRole('status').textContent).toContain('nao is fixing it');

		rerender(renderFixedStory('fixing', 1));
		rerender(renderFixedStory(null, 1));
		expect(queryClient.invalidateQueries).not.toHaveBeenCalled();

		rerender(renderFixedStory(null, 0));
		expect(queryClient.invalidateQueries).toHaveBeenCalledOnce();
		autoFixStatusQuery.data = null;
	});

	it('checks for an automatic fix again when a new refresh failure arrives', () => {
		autoFixStatusQuery.refetch.mockClear();
		const renderFailure = (failedAt: string) => (
			<TooltipProvider>
				<StoryPageHeader
					title='Revenue'
					storyId='story-1'
					live={{ isLive: true, lastRefreshFailure: { errorMessage: 'No output generated.', failedAt } }}
				/>
			</TooltipProvider>
		);
		const { rerender } = render(renderFailure('2026-12-14T10:00:00Z'));
		rerender(renderFailure('2026-12-14T10:00:00Z'));
		expect(autoFixStatusQuery.refetch).not.toHaveBeenCalled();

		rerender(renderFailure('2026-12-14T10:05:00Z'));
		expect(autoFixStatusQuery.refetch).toHaveBeenCalledOnce();
	});
});

describe('StoryPageHeader actions', () => {
	beforeEach(() => {
		favoritesQuery.data = undefined;
		resolvedStoryQuery.data = undefined;
		movableStory.value = undefined;
		archiveStory.mockClear();
	});

	it.each([
		[
			'archives an active story',
			{ isOwner: true, isArchived: false, projectId: 'project-1' },
			'Archive',
			'archiveShared',
		],
		[
			'unarchives an archived story',
			{ isOwner: true, isArchived: true, projectId: 'project-1' },
			'Unarchive',
			'unarchiveShared',
		],
	])('%s from the actions menu', (_, story, label, procedure) => {
		resolvedStoryQuery.data = story;
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });

		openDropdownMenu('More actions');
		fireEvent.click(screen.getByRole('menuitem', { name: label }));

		expect(archiveStory).toHaveBeenCalledWith(procedure, { storyId: 'story-1' });
	});

	it.each([
		['the user does not own the story', { isOwner: false, isArchived: true, projectId: 'project-1' }],
		['the story belongs to another project', { isOwner: true, isArchived: true, projectId: 'project-2' }],
	])('hides archiving when %s', (_, story) => {
		resolvedStoryQuery.data = story;
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });

		openDropdownMenu('More actions');

		expect(screen.queryByRole('menuitem', { name: /archive/i })).toBeNull();
	});

	it.each([
		['can move the story', { storyId: 'story-1', isOwner: true }, 1],
		['cannot move the story', undefined, 0],
	])('offers to move the story to a folder only when the user %s', (_, story, expectedCount) => {
		movableStory.value = story;
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });

		openDropdownMenu('More actions');

		expect(screen.queryAllByRole('menuitem', { name: 'Move to folder' })).toHaveLength(expectedCount);
	});

	it.each([
		['can rename the story', true, 1],
		['cannot rename the story', false, 0],
	])('offers to rename the story only when the user %s', (_, canRename, expectedCount) => {
		renderPageHeader({ title: 'Revenue', storyId: 'story-1', canRename });

		openDropdownMenu('More actions');

		expect(screen.queryAllByRole('menuitem', { name: 'Rename' })).toHaveLength(expectedCount);
	});

	it('renders a share button that calls onShare', () => {
		const onShare = vi.fn();
		renderPageHeader({ title: 'Revenue', onShare });

		fireEvent.click(screen.getByRole('button', { name: 'Share' }));

		expect(onShare).toHaveBeenCalledOnce();
	});

	it('only shows the header star once the story is favorited', () => {
		favoritesQuery.data = { storyIds: ['story-1'] };
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });

		expect(screen.getByRole('button', { name: 'Remove from favorites' })).toBeDefined();
	});

	it('hides the header star when the story is not favorited', () => {
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });

		expect(screen.queryByRole('button', { name: 'Remove from favorites' })).toBeNull();
	});

	it('submits story feedback with the chosen vote and optional message', () => {
		render(
			<TooltipProvider>
				<StoryPageHeader title='Revenue' storyId='story-1' />
			</TooltipProvider>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Good story' }));
		fireEvent.change(screen.getByRole('textbox'), { target: { value: '  Clear charts  ' } });
		fireEvent.click(screen.getByRole('button', { name: 'Submit' }));

		expect(submitStoryFeedback).toHaveBeenCalledWith({
			storyId: 'story-1',
			vote: 'up',
			explanation: 'Clear charts',
		});
	});

	it('closes and expands the side panel it is shown in', () => {
		const panelHost = { onClose: vi.fn(), onExpand: vi.fn() };
		render(
			<TooltipProvider>
				<StoryPanelHostProvider value={panelHost}>
					<StoryPageHeader title='Revenue' />
				</StoryPanelHostProvider>
			</TooltipProvider>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Close' }));
		openDropdownMenu('More actions');
		fireEvent.click(screen.getByRole('menuitem', { name: 'Expand' }));

		expect(panelHost.onClose).toHaveBeenCalledOnce();
		expect(panelHost.onExpand).toHaveBeenCalledOnce();
	});

	it('hides story feedback when there is no persisted story', () => {
		render(
			<TooltipProvider>
				<StoryPageHeader title='Revenue' />
			</TooltipProvider>,
		);

		expect(screen.queryByRole('button', { name: 'Good story' })).toBeNull();
	});
});

describe('StoryPageHeader on mobile', () => {
	beforeEach(() => {
		viewport.isMobile = true;
		submitStoryFeedback.mockClear();
	});

	afterEach(() => {
		viewport.isMobile = false;
	});

	it.each([
		['shares', 'Share', 'menuitem', (props: MobileHeaderProps) => expect(props.onShare).toHaveBeenCalledOnce()],
		[
			'opens the live settings of',
			'Live story',
			'menuitem',
			(props: MobileHeaderProps) => expect(props.live.onOpenSettings).toHaveBeenCalledOnce(),
		],
		[
			'refreshes',
			'Refresh data',
			'menuitem',
			(props: MobileHeaderProps) => expect(props.live.onRefresh).toHaveBeenCalledOnce(),
		],
		[
			'shows the code of',
			'Code',
			'menuitemradio',
			(props: MobileHeaderProps) => expect(props.viewModeControls.onViewModeChange).toHaveBeenCalledWith('code'),
		],
		[
			'selects an element of',
			'Select an element to ask about',
			'menuitem',
			(props: MobileHeaderProps) => expect(props.elementSelection.onSelectingChange).toHaveBeenCalledWith(true),
		],
		[
			'rates',
			'Good story',
			'menuitem',
			() => {
				fireEvent.click(screen.getByRole('button', { name: 'Submit' }));
				expect(submitStoryFeedback).toHaveBeenCalledWith({
					storyId: 'story-1',
					vote: 'up',
					explanation: undefined,
				});
			},
		],
	])('%s the story from the actions menu instead of the header', (_, name, itemRole, expectOutcome) => {
		const props = createMobileHeaderProps();
		renderPageHeader(props);
		expect(screen.queryByRole('button', { name })).toBeNull();

		openDropdownMenu('More actions');
		fireEvent.click(screen.getByRole(itemRole, { name }));

		expectOutcome(props);
	});

	it('tells viewers without live settings when the live story was updated', () => {
		renderPageHeader({
			title: 'Revenue',
			live: { isLive: true, isInActionsMenu: true, cachedAt: new Date(Date.now() - 5 * 60_000) },
		});
		expect(screen.queryByText('5m ago')).toBeNull();

		openDropdownMenu('More actions');

		expect(screen.getByRole('menuitem', { name: /^Live story.*Updated 5m ago$/ })).toBeTruthy();
	});
});

describe('StoryPageHeader in a conversation', () => {
	const viewer = { id: 'user-1', name: 'User', email: 'user@example.com' };
	const storyChat = { storyId: 'story-1', isOwner: true, canChat: true };

	afterEach(() => {
		cleanup();
		setMcpAppSession(null);
		vi.restoreAllMocks();
	});

	it('keeps the actions that save the story directly, without sharing it', () => {
		setMcpAppSession({
			token: 'naoapp_token',
			viewer,
			projectId: 'project-1',
			host: { canAsk: false, canDownload: false },
		});
		renderPageHeader({ title: 'Revenue', storyId: 'story-1', onShare: vi.fn() });

		expect(screen.queryByRole('button', { name: 'Share' })).toBeNull();
		expect(screen.getByRole('button', { name: 'Good story' })).toBeTruthy();
	});

	it('opens the monitoring of the story in the view instead of asking the conversation', () => {
		setMcpAppSession({
			token: 'naoapp_token',
			viewer,
			projectId: 'project-1',
			host: { canAsk: true, canDownload: false },
		});
		const onOpenAnalytics = vi.fn();
		renderPageHeader({ title: 'Revenue', storyId: 'story-1', storyChat, onOpenAnalytics });

		openDropdownMenu('More actions');
		fireEvent.click(screen.getByRole('menuitem', { name: 'Monitoring' }));

		expect(onOpenAnalytics).toHaveBeenCalledOnce();
	});
});

describe('StoryPageHeader story origin', () => {
	it.each([
		['shows', true],
		['hides', false],
	])('%s where the story came from depending on whether its versions are shown', (_label, hasVersions) => {
		renderPageHeader({
			title: 'Revenue',
			storyId: 'story-1',
			versionControls: hasVersions
				? { currentVersion: 1, versions: [], isViewingLatest: true, onSelectVersion: vi.fn() }
				: undefined,
		});

		expect(Boolean(screen.queryByText('origin of story-1'))).toBe(hasVersions);
	});

	it.each([
		{ origin: 'elsewhere', fromInbox: undefined, crumbs: [] },
		{ origin: 'the inbox list', fromInbox: { item: 'item-1' }, crumbs: ['Inbox'] },
		{ origin: 'a review', fromInbox: { item: 'item-1', review: 'review-1' }, crumbs: ['Inbox', 'Review'] },
	])('shows the inbox crumbs of a story opened from $origin', ({ fromInbox, crumbs }) => {
		historyState.fromInbox = fromInbox;
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });
		historyState.fromInbox = undefined;
		const breadcrumb = screen.queryByRole('navigation', { name: 'Inbox navigation' });

		expect(
			breadcrumb
				? within(breadcrumb)
						.getAllByRole('button')
						.map((crumb) => crumb.textContent)
				: [],
		).toEqual(crumbs);
	});

	it.each([
		{ crumb: 'Inbox', fromInbox: { item: 'item-1' }, goesBack: true },
		{ crumb: 'Review', fromInbox: { item: 'item-1', review: 'review-1' }, goesBack: true },
		{ crumb: 'Inbox', fromInbox: { item: 'item-1', review: 'review-1' }, goesBack: false },
	])('returns through $crumb to where the inbox stood ($fromInbox)', ({ crumb, fromInbox, goesBack }) => {
		historyBack.mockClear();
		navigate.mockClear();
		historyState.fromInbox = fromInbox;
		renderPageHeader({ title: 'Revenue', storyId: 'story-1' });
		historyState.fromInbox = undefined;

		fireEvent.click(screen.getByRole('button', { name: crumb }));

		expect(historyBack).toHaveBeenCalledTimes(goesBack ? 1 : 0);
		expect(navigate.mock.calls).toEqual(goesBack ? [] : [[{ to: '/inbox', search: { item: 'item-1' } }]]);
	});
});

describe('StoryPageHeader editing subheader', () => {
	it('hides save controls in Preview when the story is clean', () => {
		renderPageHeader({
			title: 'Revenue',
			viewModeControls: { viewMode: 'preview', onViewModeChange: vi.fn() },
		});

		expect(screen.queryByText('Unsaved changes')).toBeNull();
		expect(screen.queryByRole('button', { name: /save/i })).toBeNull();
	});

	it('keeps save controls in Preview when the code draft is dirty', () => {
		renderPageHeader({
			title: 'Revenue',
			viewModeControls: {
				viewMode: 'preview',
				onViewModeChange: vi.fn(),
				isCodeDirty: true,
				onSave: vi.fn(),
				onCancel: vi.fn(),
			},
		});

		expect(screen.getByText('Unsaved changes')).toBeDefined();
		expect(screen.getByRole('button', { name: /save/i })).toBeDefined();
		expect(screen.getByRole('button', { name: /cancel/i })).toBeDefined();
	});

	it('keeps save controls on App when custom files are unsaved', () => {
		const onSave = vi.fn();
		const onDiscard = vi.fn();
		renderPageHeader({
			title: 'Revenue',
			viewModeControls: {
				viewMode: 'app',
				onViewModeChange: vi.fn(),
				unsavedFiles: { count: 1, onSave, onDiscard },
			},
		});

		expect(screen.getByText('1 unsaved file')).toBeDefined();
		fireEvent.click(screen.getByRole('button', { name: /save & publish/i }));
		fireEvent.click(screen.getByRole('button', { name: /discard/i }));

		expect(onSave).toHaveBeenCalledOnce();
		expect(onDiscard).toHaveBeenCalledOnce();
	});

	it('disables save when no custom files remain', () => {
		renderPageHeader({
			title: 'Revenue',
			viewModeControls: {
				viewMode: 'app',
				onViewModeChange: vi.fn(),
				unsavedFiles: { count: 0, onSave: vi.fn(), onDiscard: vi.fn() },
			},
		});

		expect(screen.getByRole('button', { name: /save & publish/i }).hasAttribute('disabled')).toBe(true);
	});
});

describe('StoryPageHeader on an older version', () => {
	afterEach(cleanup);

	it('tells the user when restoring the version failed', () => {
		render(
			<TooltipProvider>
				<StoryPageHeader
					title='Revenue'
					viewModeControls={{
						viewMode: 'preview',
						onViewModeChange: vi.fn(),
						saveError: 'Someone saved a newer version while you were editing.',
					}}
					versionControls={{
						currentVersion: 2,
						versions: [],
						isViewingLatest: false,
						onSelectVersion: vi.fn(),
						onRestore: vi.fn(),
					}}
				/>
			</TooltipProvider>,
		);

		expect(screen.getByRole('alert').textContent).toContain('Someone saved a newer version');
		expect(screen.getByRole('button', { name: /restore/i })).toBeTruthy();
	});
});

type MobileHeaderProps = ReturnType<typeof createMobileHeaderProps>;

function createMobileHeaderProps() {
	return {
		title: 'Revenue',
		storyId: 'story-1',
		onShare: vi.fn(),
		live: { isLive: true, onOpenSettings: vi.fn(), onRefresh: vi.fn() },
		viewModeControls: { viewMode: 'preview' as const, onViewModeChange: vi.fn() },
		elementSelection: { isSelecting: false, onSelectingChange: vi.fn() },
	};
}

function renderHeader(canRefresh: boolean, onRefresh: () => void) {
	renderPageHeader({ title: 'Revenue', authorName: 'Test User', live: { isLive: true, canRefresh, onRefresh } });
}

function renderFailedStory(isRefreshing: boolean) {
	renderPageHeader({
		title: 'Revenue',
		live: {
			isLive: true,
			lastRefreshFailure: { errorMessage: 'No output generated.', failedAt: new Date() },
			isRefreshing,
		},
	});
}

function renderPageHeader(props: ComponentProps<typeof StoryPageHeader>) {
	render(
		<TooltipProvider>
			<StoryPageHeader {...props} />
		</TooltipProvider>,
	);
}
