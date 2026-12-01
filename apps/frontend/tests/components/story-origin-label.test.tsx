// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { openDropdownMenu } from '../helpers/dropdown-menu';

import { StoryOriginLabel } from '@/components/story-origin-label';

const mocks = vi.hoisted(() => ({ origin: null as unknown, openChat: vi.fn(), onHiddenChange: vi.fn() }));

vi.mock('@tanstack/react-query', () => ({ useQuery: () => ({ data: mocks.origin }) }));
vi.mock('@/main', () => ({ trpc: { story: { getOrigin: { queryOptions: () => ({ queryKey: 'origin' }) } } } }));
vi.mock('@/hooks/use-open-story-chat', () => ({ useOpenStoryChat: () => ({ openChat: mocks.openChat }) }));

const ORIGIN_CHAT = { via: 'chat', chatId: 'origin-chat', title: 'Revenue analysis', updatedAt: new Date() };
const FOLDED_MENU = 'Show where this story comes from';
const ORIGINS_WITHOUT_CHAT: [object, string][] = [
	[{ via: 'deleted_chat' }, 'from a deleted chat'],
	[{ via: 'member_chat', ownerName: 'Alice' }, "from Alice's chat"],
	[{ via: 'mcp' }, 'via MCP'],
	[{ via: 'copy' }, 'duplicated'],
];

describe('StoryOriginLabel', () => {
	beforeEach(() => {
		vi.stubGlobal(
			'ResizeObserver',
			class {
				constructor(private readonly callback: ResizeObserverCallback) {}
				observe(target: Element) {
					this.callback([{ target } as ResizeObserverEntry], this as unknown as ResizeObserver);
				}
				unobserve() {}
				disconnect() {}
			},
		);
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
		mocks.origin = null;
		mocks.openChat.mockClear();
		mocks.onHiddenChange.mockClear();
	});

	it('opens the chat the story was made in', () => {
		mocks.origin = ORIGIN_CHAT;
		renderLabel();

		fireEvent.click(screen.getByRole('button', { name: 'Revenue analysis' }));

		expect(mocks.openChat).toHaveBeenCalledWith('origin-chat');
		expect(screen.queryByRole('button', { name: FOLDED_MENU })).toBeNull();
	});

	it('folds the chat into a menu after "from" when it does not fit', async () => {
		mocks.origin = ORIGIN_CHAT;
		vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(200);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(40);
		renderLabel();

		expect(screen.getByText('from')).toBeTruthy();
		openDropdownMenu(FOLDED_MENU);
		expect(await screen.findByText('Origin chat')).toBeTruthy();
		fireEvent.click(screen.getByRole('menuitem', { name: /^Revenue analysis/ }));

		expect(mocks.openChat).toHaveBeenCalledWith('origin-chat');
	});

	it.each(ORIGINS_WITHOUT_CHAT)('keeps an origin with nothing to open as plain text: %o', (origin, text) => {
		mocks.origin = origin;
		vi.spyOn(HTMLElement.prototype, 'scrollWidth', 'get').mockReturnValue(200);
		vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockReturnValue(40);
		const { container } = renderLabel();

		expect(container.textContent).toBe(text);
		expect(screen.queryByRole('button')).toBeNull();
	});

	it('tells the header when the row has wrapped the origin out of view', () => {
		mocks.origin = { via: 'mcp' };
		vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
			const top = this.tagName === 'SPAN' ? 24 : 0;
			return { top, bottom: top + 24, height: 24 } as DOMRect;
		});
		render(
			<div>
				<StoryOriginLabel storyId='story-1' onHiddenChange={mocks.onHiddenChange} />
			</div>,
		);

		expect(mocks.onHiddenChange).toHaveBeenLastCalledWith('via MCP');
	});

	it('shows nothing when the origin is unknown', () => {
		const { container } = renderLabel();

		expect(container.textContent).toBe('');
	});
});

function renderLabel() {
	return render(<StoryOriginLabel storyId='story-1' onHiddenChange={mocks.onHiddenChange} />);
}
