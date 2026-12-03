// @vitest-environment jsdom

import { act, cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskBar } from '@/components/ask-bar';

vi.mock('@/components/chat-input-prompt', () => ({ ChatPrompt: () => null }));
vi.mock('@/components/chat-messages/chat-messages', () => ({ ChatMessagesContent: () => null }));
vi.mock('@/contexts/agent.provider', () => ({}));
vi.mock('@/hooks/use-open-citation', () => ({ useOpenCitation: () => vi.fn() }));

describe('AskBar', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it('publishes its height on its container as it resizes and takes it back once unmounted', () => {
		const resizeTo = stubResizeObserver();
		const { container, unmount } = render(
			<AskBar placeholder='Ask' isAsking={false} hasAskFailed={false} onAsk={async () => 'chat-id'} />,
		);

		act(() => resizeTo(84));
		expect(container.style.getPropertyValue('--ask-bar-inset')).toBe('84px');

		act(() => resizeTo(132));
		expect(container.style.getPropertyValue('--ask-bar-inset')).toBe('132px');

		unmount();
		expect(container.style.getPropertyValue('--ask-bar-inset')).toBe('');
	});
});

/** Returns a resize that gives every observed element the height and tells its observer. */
function stubResizeObserver() {
	const observations: { target: HTMLElement; callback: ResizeObserverCallback }[] = [];
	vi.stubGlobal(
		'ResizeObserver',
		class {
			constructor(private readonly callback: ResizeObserverCallback) {}
			observe(target: HTMLElement) {
				observations.push({ target, callback: this.callback });
			}
			disconnect() {}
		},
	);
	return (height: number) => {
		for (const { target, callback } of observations) {
			Object.defineProperty(target, 'offsetHeight', { configurable: true, value: height });
			const entry = { target, contentRect: { width: 400, height } } as unknown as ResizeObserverEntry;
			callback([entry], {} as ResizeObserver);
		}
	};
}
