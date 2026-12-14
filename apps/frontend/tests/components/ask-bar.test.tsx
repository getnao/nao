// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { AskBar, AskInput } from '@/components/ask-bar';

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

describe('AskInput', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it.each([
		{
			way: 'pasted',
			add: (form: HTMLFormElement, image: File) =>
				fireEvent.paste(form, { clipboardData: { items: [{ kind: 'file', getAsFile: () => image }] } }),
		},
		{
			way: 'picked from the paperclip',
			add: (form: HTMLFormElement, image: File) =>
				fireEvent.change(form.querySelector('input[type="file"]')!, { target: { files: [image] } }),
		},
	])('sends an image $way with the question, even without text', async ({ add }) => {
		stubResizeObserver();
		const onSubmit = vi.fn();
		render(
			<AskInput
				promptRef={{ current: null }}
				placeholder='Ask'
				citations={[]}
				isSending={false}
				onRemoveCitation={vi.fn()}
				onSubmit={onSubmit}
			/>,
		);
		const sendButton = screen.getByRole<HTMLButtonElement>('button', { name: 'Send' });
		const screenshot = new File(['png-bytes'], 'screenshot.png', { type: 'image/png' });

		add(sendButton.closest('form')!, screenshot);
		await waitFor(() => expect(sendButton.disabled).toBe(false));
		fireEvent.click(sendButton);

		expect(onSubmit).toHaveBeenCalledWith(
			expect.objectContaining({ text: '', images: [{ mediaType: 'image/png', data: btoa('png-bytes') }] }),
		);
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
