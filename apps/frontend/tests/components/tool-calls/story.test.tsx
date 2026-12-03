// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { ReactNode } from 'react';
import type { UIToolPart } from '@nao/backend/chat';
import { StoryToolCall } from '@/components/tool-calls/story';
import { TooltipProvider } from '@/components/ui/tooltip';

const mocks = vi.hoisted(() => ({
	agent: { isReadonly: false, isRunning: false } as { isReadonly: boolean; isRunning: boolean } | null,
	messages: [] as unknown[],
	latestStory: { storyId: 'story-1', title: 'Revenue', isLive: false } as Record<string, unknown>,
	isSidePanelReadonly: false,
	latestStoryQuery: undefined as { enabled?: boolean } | undefined,
}));

vi.mock('@tanstack/react-query', () => ({
	useQuery: (options: { enabled?: boolean }) => {
		mocks.latestStoryQuery = options;
		return { data: mocks.latestStory };
	},
}));
vi.mock('@/main', () => ({
	trpc: { story: { getLatest: { queryOptions: () => ({ queryKey: ['latestStory'] }) } } },
}));
vi.mock('@/contexts/agent.provider', () => ({
	useOptionalAgentContext: () => mocks.agent,
	useAgentMessagesSelector: (selector: (messages: unknown[]) => unknown) => selector(mocks.messages),
}));
vi.mock('@/contexts/side-panel', () => ({
	useSidePanel: () => ({
		open: vi.fn(),
		isVisible: false,
		currentStorySlug: null,
		chatId: null,
		isReadonlyMode: mocks.isSidePanelReadonly,
	}),
}));
vi.mock('@/hooks/use-chat-id', () => ({ useChatId: () => 'chat-1' }));
vi.mock('@/hooks/use-refresh-story-chat', () => ({ useRefreshStoryChat: () => {} }));
vi.mock('@/hooks/use-active-story-theme', () => ({ useActiveStoryTheme: () => null }));
vi.mock('@/components/story-theme-provider', () => ({ useStoryThemeForCurrentMode: () => null }));
vi.mock('@/components/story-card', () => ({
	StoryCard: ({ status }: { status: ReactNode }) => <div>{status}</div>,
}));
vi.mock('@/components/story-move-to-folder', () => ({ StoryMoveToFolderButton: () => null }));
vi.mock('@/components/side-panel/story-viewer', () => ({ StoryViewer: () => null }));
vi.mock('@/components/side-panel/live-story-settings-dialog', () => ({
	LiveStorySettingsDialog: ({ open, proposeLive }: { open: boolean; proposeLive?: boolean }) =>
		open ? <div>{proposeLive ? 'Proposed live settings' : 'Live settings'}</div> : null,
}));
vi.mock('@/components/side-panel/hooks/use-story-viewer-live-settings', () => ({
	useStoryViewerLiveSettings: () => ({
		isLive: false,
		isLiveTextDynamic: true,
		cacheSchedule: null,
		cacheScheduleDescription: null,
		isUpdating: false,
		handleSaveSettings: vi.fn(),
	}),
}));

const createPart = storyPart('call-1', 'create', 1);
const updatePart = storyPart('call-2', 'update', 2);

beforeEach(() => {
	localStorage.setItem('nao-live-story-hinted-stories', JSON.stringify(['a', 'b', 'c']));
	mocks.agent = { isReadonly: false, isRunning: false };
	mocks.messages = [{ id: 'assistant-1', role: 'assistant', parts: [createPart, updatePart] }];
	mocks.latestStory = { storyId: 'story-1', title: 'Revenue', isLive: false };
	mocks.isSidePanelReadonly = false;
});

afterEach(() => {
	cleanup();
	localStorage.clear();
});

describe('StoryToolCall live offer', () => {
	it.each([
		['it is the last story call', []],
		['a later edit failed', [{ ...updatePart, toolCallId: 'call-3', state: 'output-error', output: undefined }]],
		[
			'a later call saved a same-slug story of another chat',
			[{ ...updatePart, toolCallId: 'call-3', output: { ...updatePart.output, story_chat_id: 'chat-2' } }],
		],
	])('offers live mode on the last saved card of the story when %s, proposing a schedule', (_, laterParts) => {
		mocks.messages = [{ id: 'assistant-1', role: 'assistant', parts: [createPart, updatePart, ...laterParts] }];
		renderStoryCall(updatePart);

		fireEvent.click(screen.getByText('Make live'));

		expect(screen.getByText('Proposed live settings')).toBeDefined();
	});

	it.each([
		['an earlier card of the story', () => createPart],
		[
			'a story the user still gets the toggle hint for',
			() => {
				hintedStories(['a', 'b']);
				return updatePart;
			},
		],
		[
			'a story that is already live',
			() => {
				mocks.latestStory = { ...mocks.latestStory, isLive: true };
				return updatePart;
			},
		],
		[
			'a readonly chat',
			() => {
				mocks.agent = { isReadonly: true, isRunning: false };
				return updatePart;
			},
		],
		[
			'a chat whose agent is still running',
			() => {
				mocks.agent = { isReadonly: false, isRunning: true };
				return updatePart;
			},
		],
		[
			'a chat without an agent',
			() => {
				mocks.agent = null;
				return updatePart;
			},
		],
	])('does not offer live mode on %s', (_, arrange) => {
		renderStoryCall(arrange());

		expect(screen.queryByText('Make live')).toBeNull();
	});
});

describe('StoryToolCall latest version', () => {
	it.each([
		{ isSidePanelReadonly: false, expected: true },
		{ isSidePanelReadonly: true, expected: false },
	])(
		'loads the latest story version only for its editors (readonly: $isSidePanelReadonly)',
		({ isSidePanelReadonly, expected }) => {
			mocks.isSidePanelReadonly = isSidePanelReadonly;
			renderStoryCall(updatePart);

			expect(mocks.latestStoryQuery?.enabled).toBe(expected);
		},
	);
});

function renderStoryCall(toolPart: UIToolPart<'story'>) {
	return render(
		<TooltipProvider>
			<StoryToolCall toolPart={toolPart} />
		</TooltipProvider>,
	);
}

function hintedStories(storyIds: string[]) {
	localStorage.setItem('nao-live-story-hinted-stories', JSON.stringify(storyIds));
}

function storyPart(toolCallId: string, action: 'create' | 'update', version: number): UIToolPart<'story'> {
	return {
		type: 'tool-story',
		toolCallId,
		state: 'output-available',
		input: { action, id: 'revenue', title: 'Revenue', code: '# Revenue' },
		output: { success: true, id: 'revenue', version, title: 'Revenue' },
	} as UIToolPart<'story'>;
}
