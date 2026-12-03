// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskBar } from '@/components/ask-bar';

vi.mock('@/components/chat-input-prompt', () => ({ ChatPrompt: () => null }));
vi.mock('@/components/chat-messages/chat-messages', () => ({ ChatMessagesContent: () => null }));
vi.mock('@/contexts/agent.provider', () => ({}));
vi.mock('@/hooks/use-open-citation', () => ({ useOpenCitation: () => vi.fn() }));

const BAR_HEIGHT = 84;

describe('AskBar', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('publishes its height on its container and takes it back once unmounted', () => {
		stubResizeObserverWithHeight(BAR_HEIGHT);
		const { container, unmount } = render(
			<AskBar placeholder='Ask' isAsking={false} hasAskFailed={false} onAsk={async () => 'chat-id'} />,
		);

		expect(container.style.getPropertyValue('--ask-bar-inset')).toBe(`${BAR_HEIGHT}px`);

		unmount();

		expect(container.style.getPropertyValue('--ask-bar-inset')).toBe('');
	});
});

function stubResizeObserverWithHeight(height: number) {
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(private readonly callback: ResizeObserverCallback) {}
			observe(target: HTMLElement) {
				Object.defineProperty(target, 'offsetHeight', { configurable: true, value: height });
				const entry = { target, contentRect: { width: 400, height } } as unknown as ResizeObserverEntry;
				this.callback([entry], this as unknown as ResizeObserver);
			}
			disconnect() {}
		},
	);
}
