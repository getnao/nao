// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { openDropdownMenu } from '../helpers/dropdown-menu';
import type { UIMessage, UIMessagePart } from '@nao/backend/chat';
import type { ChatPanelSection, ConversationCostTier } from '@nao/shared/types';
import { ChatArtifactsMenu, useIsChatOverviewDocked } from '@/components/chat-artifacts-menu';
import { TooltipProvider } from '@/components/ui/tooltip';
import { FollowUpFiller, SetChatInputCallbackProvider } from '@/contexts/set-chat-input-callback';

const mocks = vi.hoisted(() => ({
	sections: [] as ChatPanelSection[],
	setSections: vi.fn(),
	density: 'detailed' as 'detailed' | 'hidden',
	contextUsage: undefined as
		| {
				tokensUsed: number;
				contextWindow: number | null;
				cost: { costUsd: number | null; tier: ConversationCostTier };
		  }
		| undefined,
	budget: null as {
		label: string;
		spendUsd: number;
		limitUsd: number;
		resetLabel: string;
		period: 'day' | 'week' | 'month' | 'year';
	} | null,
	features: { storyCreationEnabled: true, customStoryCreationEnabled: true },
	messages: [] as UIMessage[],
	openSidePanel: vi.fn(),
	revealToolCall: vi.fn(),
	fillChatInput: vi.fn(),
	isReadonly: false,
	savedStories: [] as { storySlug: string; title: string }[],
}));

vi.mock('@tanstack/react-query', () => ({
	useQuery: ({ enabled }: { enabled: boolean }) => ({ data: enabled ? mocks.savedStories : undefined }),
}));

vi.mock('@/main', () => ({
	trpc: { story: { listStories: { queryOptions: () => ({ queryKey: ['stories'] }) } } },
}));

vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => vi.fn(),
}));

vi.mock('@/lib/tool-call-reveal', () => ({
	revealToolCall: mocks.revealToolCall,
}));

vi.mock('@/hooks/use-mentioned-stories', () => ({
	useMentionedStories: () => [],
	useOpenMentionedStory: () => vi.fn(),
}));

vi.mock('@/components/side-panel/open-story-in-side-panel', () => ({
	useOpenStoryInSidePanel: () => vi.fn(),
}));

vi.mock('@/hooks/use-user-preferences', () => ({
	useChatPanelSections: () => [mocks.sections, mocks.setSections],
}));

vi.mock('@/hooks/use-tool-call-density', () => ({
	useToolCallDensity: () => [mocks.density, vi.fn(), { canChange: true, isLoading: false }],
}));

vi.mock('@/hooks/use-effective-user-group-features', () => ({
	useEffectiveUserGroupFeatures: () => mocks.features,
}));

vi.mock('@/hooks/use-tightest-budget', () => ({
	useTightestBudget: () => mocks.budget,
}));

vi.mock('@/hooks/use-chat-context-usage', () => ({
	useChatContextUsage: () => ({ chatId: 'chat-1', hasAssistantMessage: true, contextUsage: mocks.contextUsage }),
}));

vi.mock('@/components/ui/chat-input-context-window-ring', () => ({
	ContextWindowBar: () => <div>Context bar</div>,
}));

vi.mock('@/contexts/agent.provider', () => ({
	useAgentMessagesSelector: (selector: (messages: UIMessage[]) => unknown) => selector(mocks.messages),
	useAgentActions: () => ({ isReadonly: mocks.isReadonly }),
}));

vi.mock('@/contexts/side-panel', () => ({
	useSidePanelActions: () => ({ open: mocks.openSidePanel }),
}));

vi.mock('@/components/side-panel/story-viewer', () => ({
	StoryViewer: () => null,
}));

vi.mock('@/components/side-panel/attachment-viewer', () => ({
	AttachmentViewer: () => null,
}));

function assistant(id: string, ...parts: UIMessagePart[]): UIMessage {
	return { id, role: 'assistant', parts };
}

function user(id: string, ...parts: UIMessagePart[]): UIMessage {
	return { id, role: 'user', parts };
}

const storyPart = {
	type: 'tool-story',
	toolCallId: 'call_story',
	state: 'output-available',
	input: { action: 'create', id: 'revenue', title: 'Revenue', code: '# story' },
	output: { _version: '1', success: true, id: 'revenue', version: 1, code: '# story', title: 'Revenue' },
} as unknown as UIMessagePart;

function makeQueryPart(id: string, name: string): UIMessagePart {
	return {
		type: 'tool-execute_sql',
		toolCallId: `call_${id}`,
		state: 'output-available',
		input: { sql_query: 'SELECT 1', name },
		output: { _version: '1', id, columns: ['month', 'amount'], row_count: 12, data: [] },
	} as unknown as UIMessagePart;
}

const queryPart = makeQueryPart('query_a', 'Monthly revenue');

function makeFilePart(filename: string): UIMessagePart {
	return { type: 'file', url: `/home/uploads/${filename}`, filename, mediaType: 'text/csv' } as UIMessagePart;
}

const filePart = makeFilePart('sales.csv');
const imagePart = { type: 'file', url: '/i/logo', mediaType: 'image/png' } as UIMessagePart;

function makeWritePart(path: string, content = 'hello'): UIMessagePart {
	return {
		type: 'tool-write',
		toolCallId: `call_write_${path}`,
		state: 'output-available',
		input: { file_path: path, content },
		output: { _version: '1', path, size: content.length },
	} as unknown as UIMessagePart;
}

const chartPart = {
	type: 'tool-display_chart',
	toolCallId: 'call_chart',
	state: 'output-available',
	input: { query_id: 'query_a', chart_type: 'bar', title: 'Revenue by region' },
	output: { success: true },
} as unknown as UIMessagePart;

const untitledTablePart = {
	type: 'tool-display_chart',
	toolCallId: 'call_table',
	state: 'output-available',
	input: { query_id: 'query_a', chart_type: 'table' },
	output: { success: true },
} as unknown as UIMessagePart;

const WIDE_COLUMN = 1600;
const NARROW_COLUMN = 1000;

class ResizeObserverMock {
	constructor(private readonly callback: ResizeObserverCallback) {}
	observe(target: Element) {
		this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
	}
	unobserve() {}
	disconnect() {}
}

function renderMenu(columnWidth: number) {
	const column = document.createElement('div');
	Object.defineProperty(column, 'clientWidth', { value: columnWidth });
	document.body.appendChild(column);
	const renderElement = () => (
		<SetChatInputCallbackProvider>
			<FollowUpFiller onFill={mocks.fillChatInput} />
			<TooltipProvider>
				<ChatArtifactsMenu chatId='chat-1' chatColumn={column} />
			</TooltipProvider>
		</SetChatInputCallbackProvider>
	);
	const result = render(renderElement(), { container: column });
	return { ...result, rerender: () => result.rerender(renderElement()) };
}

function sectionHeaderText(title: string) {
	return screen.getByRole('button', { name: title }).parentElement?.textContent;
}

describe('ChatArtifactsMenu', () => {
	beforeEach(() => {
		localStorage.clear();
		vi.stubGlobal('ResizeObserver', ResizeObserverMock);
		mocks.sections = ['stories', 'charts', 'queries', 'files', 'contextWindow'];
		mocks.density = 'detailed';
		mocks.contextUsage = {
			tokensUsed: 1000,
			contextWindow: 200000,
			cost: { costUsd: null, tier: 0 },
		};
		mocks.budget = null;
		mocks.features = { storyCreationEnabled: true, customStoryCreationEnabled: true };
		mocks.messages = [user('u1', filePart), assistant('a1', storyPart, queryPart)];
		mocks.openSidePanel.mockReset();
		mocks.revealToolCall.mockReset();
		mocks.setSections.mockReset();
		mocks.isReadonly = false;
		mocks.savedStories = [];
		mocks.fillChatInput.mockReset();
	});
	afterEach(() => {
		cleanup();
		localStorage.clear();
		vi.unstubAllGlobals();
		vi.useRealTimers();
	});

	it('docks the panel without a toggle beside a wide chat, even without a story', () => {
		mocks.messages = [user('u1', filePart), assistant('a1', queryPart)];
		renderMenu(WIDE_COLUMN);

		expect(screen.queryByRole('button', { name: 'Chat details (2)' })).toBeNull();
		expect(screen.queryByText('Chat details')).toBeNull();
		expect(screen.getByText('Files')).toBeDefined();
		expect(screen.getByText('Queries')).toBeDefined();
		expect(screen.getByText('Context bar')).toBeDefined();
	});

	it('stays collapsed when the panel would overlap the chat', () => {
		renderMenu(NARROW_COLUMN);

		expect(screen.getByRole('button', { name: 'Chat details (3)' }).getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByText('Stories')).toBeNull();
	});

	it('lists artifacts on demand and opens a story in the side panel', async () => {
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: 'Chat details (3)' }));
		expect(screen.getByText('Stories')).toBeDefined();
		expect(screen.getByText('Files')).toBeDefined();
		act(() => screen.getByText('12 × 2').closest('button')?.focus());
		expect((await screen.findByRole('tooltip')).textContent).toBe('query_a12 rows, 2 columns');

		fireEvent.click(screen.getByText('Revenue'));
		expect(mocks.openSidePanel).toHaveBeenCalledWith(expect.anything(), { slug: 'revenue', chatId: 'chat-1' });
		expect(screen.queryByText('Stories')).toBeNull();
	});

	it.each([
		[
			'lists a story saved to the chat without a tool call, such as a kept inline page',
			false,
			['Revenue', 'Waterfall'],
		],
		['leaves the saved stories out of a chat it only reads', true, ['Revenue']],
	])('%s', (_, isReadonly, titles) => {
		mocks.isReadonly = isReadonly;
		mocks.savedStories = [
			{ storySlug: 'revenue', title: 'Revenue' },
			{ storySlug: 'waterfall', title: 'Waterfall' },
		];
		mocks.sections = ['stories'];
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: `Chat details (${titles.length})` }));

		expect(titles.every((title) => screen.queryByText(title))).toBe(true);
		expect(screen.queryByText('Waterfall') !== null).toBe(!isReadonly);
		expect(sectionHeaderText('Stories')).toBe(`Stories${titles.length}`);
	});

	it.each([
		['query', queryPart, 'Monthly revenue', 'call_query_a'],
		['chart', chartPart, 'Revenue by region', 'call_chart'],
		['untitled table by its kind', untitledTablePart, 'Untitled table', 'call_table'],
	])('reveals the tool call of the %s it lists', (_label, part, label, toolCallId) => {
		mocks.messages = [assistant('a1', part)];
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: 'Chat details (1)' }));
		fireEvent.click(screen.getByText(label));

		expect(mocks.revealToolCall).toHaveBeenCalledWith(toolCallId);
		expect(screen.queryByText(label)).toBeNull();
	});

	it.each([
		['sent image', user('u1', filePart, imagePart), 'image-1.png', 'u1:image-0'],
		['sent document', user('u1', imagePart, filePart), 'sales.csv', 'u1:document-0'],
		['created file', assistant('a1', makeWritePart('/home/notes.txt')), 'notes.txt', 'call_write_/home/notes.txt'],
	])('reveals the %s in the chat instead of opening it', (_label, message, label, targetId) => {
		mocks.sections = ['files'];
		mocks.messages = [message];
		renderMenu(WIDE_COLUMN);

		fireEvent.click(screen.getByText(label));

		expect(mocks.revealToolCall).toHaveBeenCalledWith(targetId);
		expect(mocks.openSidePanel).not.toHaveBeenCalled();
	});

	it('opens a created file directly when tool calls are hidden, as its call cannot be revealed', () => {
		mocks.density = 'hidden';
		mocks.sections = ['files'];
		mocks.messages = [assistant('a1', makeWritePart('/home/notes.txt'))];
		renderMenu(WIDE_COLUMN);

		fireEvent.click(screen.getByText('notes.txt'));

		expect(mocks.openSidePanel).toHaveBeenCalled();
		expect(mocks.revealToolCall).not.toHaveBeenCalled();
	});

	it('folds the query list past two queries and remembers when the user unfolds it', () => {
		const names = ['Revenue', 'Churn', 'Signups'];
		mocks.messages = [assistant('a1', ...names.map((name, index) => makeQueryPart(`query_${index}`, name)))];
		const { unmount } = renderMenu(WIDE_COLUMN);

		expect(screen.queryByText('Churn')).toBeNull();
		expect(screen.queryByRole('textbox', { name: 'Search queries' })).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Queries' }));
		unmount();
		renderMenu(WIDE_COLUMN);

		expect(screen.getByText('Churn')).toBeDefined();
	});

	it('remembers a section the user folded', () => {
		const { unmount } = renderMenu(WIDE_COLUMN);
		fireEvent.click(screen.getByRole('button', { name: 'Files' }));
		expect(screen.queryByText('sales.csv')).toBeNull();
		unmount();

		renderMenu(WIDE_COLUMN);
		expect(screen.getByRole('button', { name: 'Files' }).getAttribute('aria-expanded')).toBe('false');
		expect(screen.queryByText('sales.csv')).toBeNull();
	});

	it('lists uploaded and created files without an origin icon', () => {
		mocks.sections = ['files'];
		mocks.messages = [
			user('u1', makeFilePart('quarterly_revenue_breakdown_final.csv')),
			assistant('a1', makeWritePart('/home/notes.txt')),
		];
		renderMenu(WIDE_COLUMN);

		const uploaded = screen.getByRole('button', { name: 'quarterly_revenue_breakdown_final.csv' });
		const created = screen.getByRole('button', { name: 'notes.txt' });
		expect([uploaded, created].map((row) => row.querySelectorAll('svg').length)).toEqual([1, 1]);
	});

	it.each([
		['story and slides', { storyCreationEnabled: true, customStoryCreationEnabled: true }, ['Story', 'Slides']],
		['stories only', { storyCreationEnabled: true, customStoryCreationEnabled: false }, ['Story']],
	])('nudges a user allowed %s to turn the analysis into a story', (_label, features, formats) => {
		mocks.features = features;
		mocks.sections = ['queries', 'stories'];
		mocks.messages = [assistant('a1', queryPart)];
		renderMenu(WIDE_COLUMN);

		expect(screen.getByText('Turn this analysis into a story to share it.')).toBeDefined();
		expect(sectionHeaderText('Stories')).toBe('Stories');
		openDropdownMenu('Create a story');
		expect(screen.getAllByRole('menuitem').map((item) => item.textContent)).toEqual(formats);

		fireEvent.click(screen.getByRole('menuitem', { name: formats.at(-1) }));
		expect(mocks.fillChatInput).toHaveBeenCalledWith(
			formats.length > 1 ? 'Create a slide deck from this analysis' : 'Create a story from this analysis',
		);
	});

	it.each([
		['without queries to build it from', { storyCreationEnabled: true, customStoryCreationEnabled: true }, []],
		[
			'to a user not allowed to create one',
			{ storyCreationEnabled: false, customStoryCreationEnabled: true },
			[queryPart],
		],
	])('offers no story %s', (_label, features, parts) => {
		mocks.features = features;
		mocks.sections = ['stories', 'contextWindow'];
		mocks.messages = [assistant('a1', ...parts)];
		renderMenu(WIDE_COLUMN);

		expect(screen.queryByText('Stories')).toBeNull();
		expect(screen.queryByRole('button', { name: 'Create a story' })).toBeNull();
	});

	it('marks the stories laid out as slides', async () => {
		const deckPart = {
			...storyPart,
			toolCallId: 'call_deck',
			input: { action: 'create', title: 'Deck', format: 'custom' },
			output: {
				_version: '1',
				success: true,
				id: 'deck',
				story_id: 'story-uuid',
				version: 0,
				code: '',
				title: 'Deck',
			},
		} as unknown as UIMessagePart;
		mocks.sections = ['stories'];
		mocks.messages = [
			assistant(
				'a1',
				storyPart,
				deckPart,
				makeWritePart('/stories/story-uuid/app.jsx', '<Slides><Slide /></Slides>'),
			),
		];
		renderMenu(WIDE_COLUMN);

		act(() => screen.getByRole('button', { name: 'Revenue' }).focus());
		expect(screen.queryByRole('tooltip')).toBeNull();
		act(() => screen.getByRole('button', { name: 'Deck' }).focus());
		expect((await screen.findByRole('tooltip')).textContent).toBe('Slides');
	});

	it('folds a long query list and searches it', () => {
		const names = ['Revenue by month', 'Churn', 'Signups', 'Revenue by region', 'Refunds'];
		mocks.messages = [assistant('a1', ...names.map((name, index) => makeQueryPart(`query_${index}`, name)))];
		renderMenu(WIDE_COLUMN);

		expect(screen.queryByText('Churn')).toBeNull();
		fireEvent.click(screen.getByRole('button', { name: 'Queries' }));
		fireEvent.change(screen.getByRole('textbox', { name: 'Search queries' }), { target: { value: 'revenue' } });

		expect(screen.getByText('Revenue by month')).toBeDefined();
		expect(screen.getByText('Revenue by region')).toBeDefined();
		expect(screen.queryByText('Churn')).toBeNull();
	});

	it('closes the expanded panel on Escape and on a click outside', () => {
		renderMenu(NARROW_COLUMN);
		const toggle = screen.getByRole('button', { name: 'Chat details (3)' });

		fireEvent.click(toggle);
		fireEvent.keyDown(document, { key: 'Escape' });
		expect(screen.queryByText('Stories')).toBeNull();

		fireEvent.click(toggle);
		fireEvent.pointerDown(screen.getByText('Stories'));
		expect(screen.getByText('Stories')).toBeDefined();
		fireEvent.pointerDown(document.body);
		expect(screen.queryByText('Stories')).toBeNull();
	});

	it('shows only the sections the user picked', () => {
		mocks.sections = ['files', 'contextWindow'];
		renderMenu(WIDE_COLUMN);

		expect(screen.getByText('sales.csv')).toBeDefined();
		expect(screen.getByText('Context bar')).toBeDefined();
		expect(screen.queryByText('Stories')).toBeNull();
		expect(screen.queryByText('Queries')).toBeNull();
	});

	it('leaves queries out when tool calls are hidden, as they cannot be revealed', () => {
		mocks.density = 'hidden';
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: 'Chat details (2)' }));
		expect(screen.queryByText('Queries')).toBeNull();
		expect(screen.getByText('Stories')).toBeDefined();
	});

	it('shows the budget the user is closest to exhausting', () => {
		mocks.sections = ['budget'];
		mocks.messages = [];
		mocks.budget = {
			label: 'Analysts shared budget',
			spendUsd: 12.4,
			limitUsd: 50,
			resetLabel: 'on Monday',
			period: 'week',
		};
		renderMenu(WIDE_COLUMN);

		expect(screen.getByText('$12.40/$50')).toBeDefined();
		expect(screen.getByText('Analysts shared budget · resets on Monday')).toBeDefined();
		expect(
			screen.getByRole('progressbar', { name: 'Budget · total this week used' }).getAttribute('aria-valuenow'),
		).toBe('25');
	});

	it.each([
		[
			'under pace',
			20,
			'bg-primary',
			"You've used 40% of this budget and 50% of the week has passed, so you're under pace.",
		],
		[
			'just over pace',
			27,
			'bg-primary',
			"You've used 54% of this budget and 50% of the week has passed, so you're over pace.",
		],
		[
			'well over pace',
			35,
			'bg-amber-500',
			"You've used 70% of this budget and 50% of the week has passed, so you're over pace.",
		],
		[
			'near the limit',
			46,
			'bg-destructive',
			"You've used 92% of this budget and 50% of the week has passed, so you're over pace.",
		],
	])('marks the budget pace and colors the bar %s', async (_label, spendUsd, barColor, tooltip) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-17T12:00:00.000Z'));
		mocks.sections = ['budget'];
		mocks.messages = [];
		mocks.budget = { label: 'Your budget', spendUsd, limitUsd: 50, resetLabel: 'on Monday', period: 'week' };
		renderMenu(WIDE_COLUMN);

		const bar = screen.getByRole('progressbar', { name: 'Budget · total this week used' })
			.firstElementChild as HTMLElement;
		const explanation = `${tooltip} It resets on Monday.`;
		const tick = screen.getByRole('img', { name: `Budget pace: ${explanation}` });
		expect(bar.className).toContain(barColor);
		expect(tick.style.left).toBe('50%');

		act(() => tick.focus());
		expect(document.activeElement).toBe(tick);
		expect((await screen.findByRole('tooltip')).textContent).toBe(explanation);
	});

	it('shows the chat cost row inside the docked overview panel once reached, with a new chat button', () => {
		mocks.sections = ['contextWindow'];
		mocks.messages = [];
		mocks.contextUsage = {
			tokensUsed: 1000,
			contextWindow: 200000,
			cost: { costUsd: 6.4, tier: 1 },
		};
		renderMenu(WIDE_COLUMN);

		expect(screen.getByText('Chat cost')).toBeDefined();
		expect(screen.getByText('$6.40')).toBeDefined();
		expect(screen.getByRole('button', { name: 'New chat' })).toBeDefined();
		expect(screen.queryByRole('button', { name: 'Dismiss' })).toBeNull();
	});

	it('leaves the chat cost warning out of the narrow overview popover so it only appears above the chat input', () => {
		mocks.sections = ['stories', 'contextWindow'];
		mocks.contextUsage = {
			tokensUsed: 1000,
			contextWindow: 200000,
			cost: { costUsd: 6.4, tier: 1 },
		};
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: 'Chat details (1)' }));
		expect(screen.getByText('Stories')).toBeDefined();
		expect(screen.queryByText('Chat cost')).toBeNull();
	});

	it.each([
		['below the warning threshold', ['contextWindow'] as ChatPanelSection[], { costUsd: 1.4, tier: 0 as const }],
		['when the overview panel is hidden', [] as ChatPanelSection[], { costUsd: 6.4, tier: 1 as const }],
	])('hides the chat cost warning %s', (_label, sections, cost) => {
		mocks.sections = sections;
		mocks.messages = [];
		mocks.contextUsage = { tokensUsed: 1000, contextWindow: 200000, cost };
		renderMenu(WIDE_COLUMN);

		expect(screen.queryByText('Chat cost')).toBeNull();
	});

	it('lays the sections out in the order the user picked', () => {
		mocks.sections = ['contextWindow', 'files', 'stories'];
		renderMenu(WIDE_COLUMN);

		const contextBar = screen.getByText('Context bar');
		const files = screen.getByText('Files');
		const stories = screen.getByText('Stories');
		expect(contextBar.compareDocumentPosition(files) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
		expect(files.compareDocumentPosition(stories) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
	});

	it('picks the sections from a right-click on the overview, keeping their order', () => {
		mocks.sections = ['files', 'stories'];
		renderMenu(WIDE_COLUMN);

		fireEvent.contextMenu(screen.getByText('sales.csv'));
		const items = screen.getAllByRole('menuitemcheckbox');
		expect(items.map((item) => [item.textContent, item.getAttribute('aria-checked')])).toEqual([
			['Files', 'true'],
			['Stories', 'true'],
			['Queries', 'false'],
			['Charts', 'false'],
			['Context', 'false'],
			['Budget', 'false'],
		]);
		expect(screen.getByRole('button', { name: 'Reorder Budget' })).toBeDefined();

		fireEvent.click(screen.getByRole('menuitemcheckbox', { name: 'Context' }));
		expect(mocks.setSections).toHaveBeenCalledWith(['files', 'stories', 'contextWindow']);
		expect(screen.getByRole('menu')).toBeDefined();
	});

	it('moves the focused section with Alt and the arrow keys', () => {
		mocks.sections = ['files', 'stories'];
		renderMenu(WIDE_COLUMN);

		fireEvent.contextMenu(screen.getByText('sales.csv'));
		fireEvent.keyDown(screen.getByRole('menuitemcheckbox', { name: 'Stories' }), { key: 'ArrowUp', altKey: true });

		expect(mocks.setSections).toHaveBeenCalledWith(['stories', 'files']);
		expect(screen.getAllByRole('menuitemcheckbox').map((item) => item.textContent)).toEqual([
			'Stories',
			'Files',
			'Queries',
			'Charts',
			'Context',
			'Budget',
		]);
	});

	it('keeps the section menu open after hiding the last section with content', () => {
		mocks.sections = ['files'];
		const { container, rerender } = renderMenu(WIDE_COLUMN);

		fireEvent.contextMenu(screen.getByText('sales.csv'));
		mocks.sections = [];
		rerender();
		expect(screen.queryByText('sales.csv')).toBeNull();
		expect(screen.getByRole('menuitemcheckbox', { name: 'Stories' })).toBeDefined();

		fireEvent.keyDown(screen.getByRole('menu'), { key: 'Escape' });
		expect(container.innerHTML).toBe('');
	});

	it('keeps the expanded panel open while its section menu is used', () => {
		renderMenu(NARROW_COLUMN);

		fireEvent.click(screen.getByRole('button', { name: 'Chat details (3)' }));
		fireEvent.contextMenu(screen.getByText('Stories'));
		fireEvent.pointerDown(screen.getByRole('menuitemcheckbox', { name: 'Files' }));

		expect(screen.getByText('Revenue')).toBeDefined();
	});

	it('renders nothing when the picked sections have nothing to show', () => {
		mocks.sections = ['stories', 'contextWindow'];
		mocks.messages = [user('u1', filePart)];
		mocks.contextUsage = undefined;
		const { container } = renderMenu(WIDE_COLUMN);

		expect(container.innerHTML).toBe('');
	});

	it('updates the docked state when the chat column mounts after an initial null render', () => {
		function Probe({ column }: { column: HTMLElement | null }) {
			return <span>{useIsChatOverviewDocked(column) ? 'docked' : 'collapsed'}</span>;
		}
		const column = document.createElement('div');
		Object.defineProperty(column, 'clientWidth', { value: WIDE_COLUMN });

		const { rerender } = render(<Probe column={null} />);
		expect(screen.getByText('collapsed')).toBeDefined();

		rerender(<Probe column={column} />);
		expect(screen.getByText('docked')).toBeDefined();
	});
});
