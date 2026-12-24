// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RowSecurityBypassStatus } from '@nao/shared/types';
import { RowSecurityReviewBanner } from '@/components/row-security-review-banner';

type ReviewOptions = { onSuccess: (data: unknown, variables: { isApproved: boolean }) => Promise<unknown> };

const mocks = vi.hoisted(() => ({
	isAdmin: true,
	bypass: 'pending' as RowSecurityBypassStatus | null,
	review: vi.fn(),
	reviewOptions: null as ReviewOptions | null,
	invalidateQueries: vi.fn(async () => undefined),
	invalidateShareSettings: vi.fn(async () => undefined),
}));

vi.mock('@tanstack/react-query', () => ({
	useQueryClient: () => ({ invalidateQueries: mocks.invalidateQueries }),
	useMutation: (options: ReviewOptions) => {
		mocks.reviewOptions = options;
		return { mutate: mocks.review, isPending: false, error: null };
	},
}));
vi.mock('@/main', () => ({
	trpc: {
		storyShare: {
			pathKey: () => [['storyShare']],
			reviewRowSecurityBypass: { mutationOptions: (options: ReviewOptions) => options },
		},
	},
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ isAdmin: mocks.isAdmin }) }));
vi.mock('@/hooks/use-share-target', () => ({
	useShareTarget: () => ({
		model: {
			storyId: 'story-1',
			owner: { id: 'owner', name: 'Ada', email: 'ada@example.com' },
			rowSecurity: { bypass: mocks.bypass, canApprove: true },
		},
		commands: { invalidate: mocks.invalidateShareSettings },
	}),
}));

describe('RowSecurityReviewBanner', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isAdmin = true;
		mocks.bypass = 'pending';
		mocks.reviewOptions = null;
	});

	afterEach(cleanup);

	it('lets an admin approve a pending request from the story', () => {
		renderBanner();

		expect(
			screen.getByText("Sharing this story with Ada's row-level data rights needs your approval."),
		).toBeTruthy();
		fireEvent.click(screen.getByRole('button', { name: 'Approve' }));

		expect(mocks.review).toHaveBeenCalledWith({ storyId: 'story-1', isApproved: true });
	});

	it('sends the optional note to the owner when an admin declines from the story', () => {
		renderBanner();

		fireEvent.click(screen.getByRole('button', { name: 'Decline' }));
		const dialog = within(screen.getByRole('dialog', { name: 'Decline this request?' }));
		fireEvent.change(dialog.getByPlaceholderText('Note to the requester'), {
			target: { value: '  Not for this audience  ' },
		});
		fireEvent.click(dialog.getByRole('button', { name: 'Decline' }));

		expect(mocks.review).toHaveBeenCalledWith({
			storyId: 'story-1',
			isApproved: false,
			note: 'Not for this audience',
		});
	});

	it("refreshes the displayed story once a decline stops lending the owner's rows", async () => {
		renderBanner();

		await mocks.reviewOptions?.onSuccess(undefined, { isApproved: false });

		expect(mocks.invalidateShareSettings).toHaveBeenCalledWith(false);
		expect(mocks.invalidateQueries).toHaveBeenCalledWith({ queryKey: [['storyShare']] });
	});

	it.each([
		{ isAdmin: false, bypass: 'pending' as const },
		{ isAdmin: true, bypass: 'approved' as const },
		{ isAdmin: true, bypass: null },
	])('stays hidden when isAdmin is $isAdmin and the request is $bypass', ({ isAdmin, bypass }) => {
		mocks.isAdmin = isAdmin;
		mocks.bypass = bypass;
		renderBanner();

		expect(screen.queryByRole('button', { name: 'Approve' })).toBeNull();
	});
});

function renderBanner() {
	render(<RowSecurityReviewBanner target={{ kind: 'standalone-story', storyId: 'story-1' }} />);
}
