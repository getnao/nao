// @vitest-environment jsdom

import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../helpers/browser-stubs';
import { AppIssueReporter } from '@/components/app-issue-reporter';

const mocks = vi.hoisted(() => ({
	domToJpeg: vi.fn(),
}));

vi.mock('modern-screenshot', () => ({ domToJpeg: mocks.domToJpeg }));

vi.mock('@tanstack/react-query', () => ({
	useQuery: ({ queryKey }: { queryKey: string[] }) =>
		queryKey[0] === 'public-config'
			? { data: { appIssueReporterEnabled: true }, isPending: false }
			: { data: { connected: true }, isPending: false },
	useMutation: () => ({ isPending: false, reset: vi.fn(), mutate: vi.fn() }),
}));

vi.mock('@tanstack/react-router', () => ({
	useMatches: () => '/_sidebar-layout/_chat-layout/$chatId',
}));

vi.mock('@/contexts/theme.provider', () => ({
	useIsDarkMode: () => false,
}));

vi.mock('@/main', () => ({
	trpc: {
		system: {
			getPublicConfig: { queryOptions: () => ({ queryKey: ['public-config'] }) },
			reportAppIssue: { mutationOptions: () => ({}) },
		},
		github: {
			getStatus: { queryOptions: () => ({ queryKey: ['github-status'] }) },
		},
	},
}));

let animationFrames: FrameRequestCallback[] = [];

beforeEach(() => {
	vi.useFakeTimers({ toFake: ['setTimeout'] });
	animationFrames = [];
	stubResizeObserver();
	vi.stubGlobal('requestAnimationFrame', (callback: FrameRequestCallback) => animationFrames.push(callback));
	mocks.domToJpeg.mockResolvedValue('data:image/jpeg;base64,c2NyZWVu');
	const appRoot = document.createElement('div');
	appRoot.id = 'app';
	document.body.append(appRoot);
});

afterEach(() => {
	cleanup();
	document.getElementById('app')?.remove();
	vi.clearAllMocks();
	vi.unstubAllGlobals();
	vi.useRealTimers();
});

it('opens the dialog before capturing the page, which waits for the dialog to be painted', async () => {
	render(<AppIssueReporter />);

	fireEvent.keyDown(document.body, { key: 'i', ctrlKey: true });

	expect(screen.getByRole('dialog')).toBeTruthy();
	expect(screen.getByText('Capturing the page…')).toBeTruthy();
	expect(mocks.domToJpeg).not.toHaveBeenCalled();

	act(() => animationFrames.forEach((callback) => callback(performance.now())));
	expect(mocks.domToJpeg).not.toHaveBeenCalled();

	await act(async () => {
		await vi.runAllTimersAsync();
	});
	expect(mocks.domToJpeg).toHaveBeenCalledWith(document.getElementById('app'), expect.anything());
	expect(screen.getByRole('img', { name: 'Page screenshot' })).toBeTruthy();
});
