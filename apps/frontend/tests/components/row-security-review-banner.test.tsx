// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { RowSecurityBypassStatus } from '@nao/shared/types';
import { RowSecurityReviewBanner } from '@/components/row-security-review-banner';

const mocks = vi.hoisted(() => ({
	isAdmin: true,
	bypass: 'pending' as RowSecurityBypassStatus | null,
	review: vi.fn(),
}));

vi.mock('@tanstack/react-query', () => ({
	useMutation: () => ({ mutate: mocks.review, isPending: false, error: null }),
}));
vi.mock('@/main', () => ({
	trpc: { storyShare: { reviewRowSecurityBypass: { mutationOptions: () => ({}) } } },
}));
vi.mock('@/hooks/use-permissions', () => ({ usePermissions: () => ({ isAdmin: mocks.isAdmin }) }));
vi.mock('@/hooks/use-share-target', () => ({
	useShareTarget: () => ({
		model: {
			storyId: 'story-1',
			owner: { id: 'owner', name: 'Ada', email: 'ada@example.com' },
			rowSecurity: { bypass: mocks.bypass, canApprove: true },
		},
		commands: { invalidate: async () => undefined },
	}),
}));

describe('RowSecurityReviewBanner', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isAdmin = true;
		mocks.bypass = 'pending';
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
