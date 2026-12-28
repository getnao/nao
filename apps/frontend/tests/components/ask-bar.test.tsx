// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ReactNode } from 'react';

import { AskBar, AskInput } from '@/components/ask-bar';
import { FixInChatButton } from '@/components/fix-in-chat-button';
import { registerEditableAskBar } from '@/stores/ask-bar';

const agent = vi.hoisted(() => ({ queueOrSendMessage: vi.fn(async () => {}), setMentions: vi.fn(), isRunning: false }));

vi.mock('@tanstack/react-router', () => ({ useNavigate: () => vi.fn(), useParams: () => undefined }));
vi.mock('@/components/chat-input-prompt', () => ({ ChatPrompt: () => null }));
vi.mock('@/components/chat-messages/chat-messages', () => ({ ChatMessagesContent: () => null }));
vi.mock('@/contexts/agent.provider', () => ({
	AgentProvider: ({ children }: { children: ReactNode }) => children,
	useAgentContext: () => agent,
	useOptionalAgentContext: () => null,
	useAgentMessagesSelector: (select: (messages: unknown[]) => unknown) => select([]),
}));
vi.mock('@/hooks/use-open-citation', () => ({ useOpenCitation: () => vi.fn() }));

describe('AskBar', () => {
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.clearAllMocks();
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

	it.each([
		{ canEdit: true, sends: true },
		{ canEdit: false, sends: false },
	])(
		'offers a fix from the page in a new question only when it can edit the story: $canEdit',
		async ({ canEdit, sends }) => {
			stubResizeObserver();
			const unregister = canEdit ? registerEditableAskBar() : () => {};
			const onAsk = vi.fn(async () => 'chat-id');
			render(
				<>
					<FixInChatButton message='Fix the story error: boom' />
					<AskBar placeholder='Ask' isAsking={false} hasAskFailed={false} onAsk={onAsk} />
				</>,
			);

			const button = screen.queryByRole('button', { name: 'Fix in chat' });
			if (button) {
				await act(async () => fireEvent.click(button));
			}
			unregister();

			expect(button !== null).toBe(sends);
			expect(agent.queueOrSendMessage).toHaveBeenCalledTimes(sends ? 1 : 0);
			if (sends) {
				expect(onAsk).toHaveBeenCalledOnce();
				expect(agent.queueOrSendMessage).toHaveBeenCalledWith(
					expect.objectContaining({ text: 'Fix the story error: boom' }),
				);
			}
		},
	);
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
			unobserve() {}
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
