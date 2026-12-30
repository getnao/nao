// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../helpers/query-client';
import type { ComponentProps } from 'react';
import { Route } from '@/routes/keep-workspace.$noticeId';

const mocks = vi.hoisted(() => ({
	noticeId: '4bcd7726-e800-4958-a616-4f07cd53a496',
	getNotice: vi.fn(),
	cancel: vi.fn(),
}));

vi.mock('@tanstack/react-router', async (importOriginal) => ({
	...(await importOriginal<object>()),
	Link: ({ to, ...props }: ComponentProps<'a'> & { to: string }) => <a {...props} href={to} />,
	createFileRoute: () => (options: Record<string, unknown>) => ({
		options,
		useParams: () => ({ noticeId: mocks.noticeId }),
	}),
}));

vi.mock('@/components/brand-logo', () => ({ BrandLogo: () => null }));
vi.mock('@/main', () => ({
	trpc: {
		organization: {
			getWorkspaceCleanupNotice: {
				queryOptions: (input: { noticeId: string }) => ({
					queryKey: ['cleanup-notice', input],
					queryFn: () => mocks.getNotice(input),
				}),
			},
			cancelWorkspaceCleanup: { mutationOptions: () => ({ mutationFn: mocks.cancel }) },
		},
	},
}));

const notice = {
	organizationName: 'Northstar Analytics',
	deadlineAt: new Date('2027-01-03T12:00:00Z'),
	status: 'pending',
};

async function renderPage() {
	const Page = Route.options.component!;
	await act(async () =>
		render(
			<QueryClientProvider client={createTestQueryClient()}>
				<Page />
			</QueryClientProvider>,
		),
	);
}

beforeAll(async () => {
	await Route.options.component?.preload?.();
});

afterEach(cleanup);

beforeEach(() => {
	mocks.getNotice.mockReset().mockResolvedValue(notice);
	mocks.cancel.mockReset().mockResolvedValue({ cancelled: true });
});

describe('Keep workspace page', () => {
	it.each([notice.deadlineAt, null])('allows confirmation when the notice deadline is %s', async (deadlineAt) => {
		mocks.getNotice.mockResolvedValue({ ...notice, deadlineAt });
		await renderPage();

		expect(await screen.findByText('Northstar Analytics')).toBeTruthy();
		if (!deadlineAt) {
			expect(screen.getByText('Five days after the warning email is sent')).toBeTruthy();
		}
		expect(mocks.getNotice).toHaveBeenCalledWith({ noticeId: mocks.noticeId });
		expect(mocks.cancel).not.toHaveBeenCalled();

		await act(async () => fireEvent.click(screen.getByRole('button', { name: 'Keep my workspace' })));
		expect(await screen.findByRole('heading', { name: 'Got it!' })).toBeTruthy();
		expect(screen.getByRole('link', { name: 'Back to home' }).getAttribute('href')).toBe('/');
		expect(mocks.cancel).toHaveBeenCalledOnce();
		expect(mocks.cancel.mock.calls[0]?.[0]).toEqual({ noticeId: mocks.noticeId });
	});

	it.each([
		{ status: 'unavailable', result: null, message: 'This cleanup notice is no longer available.' },
		{
			status: 'expired',
			result: { ...notice, status: 'expired' },
			message: 'This cleanup notice is no longer available.',
		},
		{
			status: 'cancelled',
			result: { ...notice, status: 'cancelled' },
			message: 'The scheduled cleanup was already cancelled. You don’t need to do anything.',
		},
	])('does not offer confirmation when the notice is $status', async ({ result, message }) => {
		mocks.getNotice.mockResolvedValue(result);
		await renderPage();

		expect(await screen.findByText(message)).toBeTruthy();
		if (result?.status === 'cancelled') {
			expect(screen.getByRole('heading', { name: 'No action needed' })).toBeTruthy();
			expect(screen.getByRole('link', { name: 'Back to home' }).getAttribute('href')).toBe('/');
		}
		expect(screen.queryByRole('button', { name: 'Keep my workspace' })).toBeNull();
		expect(mocks.cancel).not.toHaveBeenCalled();
	});
});
