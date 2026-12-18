// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { notificationFeedItem } from '../helpers/notification-feed-item';
import { InboxActionsBar, InboxReviewHeader, remainingReviewItems } from '@/components/inbox-actions-bar';

describe('InboxActionsBar', () => {
	afterEach(cleanup);

	it('hides itself when nothing is waiting', () => {
		const { container } = render(<InboxActionsBar count={0} onReview={vi.fn()} />);

		expect(container.firstChild).toBeNull();
	});

	it('counts a single waiting action without offering review one by one', () => {
		render(<InboxActionsBar count={1} onReview={vi.fn()} />);

		expect(screen.getByText('1 action')).toBeDefined();
		expect(screen.getByText(/waiting/)).toBeDefined();
		expect(screen.queryByRole('button', { name: 'Review one by one' })).toBeNull();
	});

	it('offers review one by one from two actions waiting', () => {
		const onReview = vi.fn();
		render(<InboxActionsBar count={2} onReview={onReview} />);

		fireEvent.click(screen.getByRole('button', { name: 'Review one by one' }));

		expect(screen.getByText('2 actions')).toBeDefined();
		expect(onReview).toHaveBeenCalledOnce();
	});
});

describe('InboxReviewHeader', () => {
	afterEach(cleanup);

	it('goes back to the inbox from the breadcrumb', () => {
		const onClose = vi.fn();
		render(<InboxReviewHeader index={0} total={2} onSkip={vi.fn()} onClose={onClose} />);

		fireEvent.click(screen.getByRole('button', { name: 'Inbox' }));

		expect(onClose).toHaveBeenCalledOnce();
	});

	it('goes to the previous action from the left arrow', () => {
		const onPrevious = vi.fn();
		render(<InboxReviewHeader index={1} total={3} onPrevious={onPrevious} onSkip={vi.fn()} onClose={vi.fn()} />);

		fireEvent.click(screen.getByRole('button', { name: /Previous/ }));

		expect(onPrevious).toHaveBeenCalledOnce();
	});

	it.each([
		{ canDecide: false, decideDisabled: true },
		{ canDecide: true, decideDisabled: false },
	])('keeps every shortcut shown on the first action (canDecide: $canDecide)', ({ canDecide, decideDisabled }) => {
		render(
			<InboxReviewHeader
				index={0}
				total={3}
				canDecide={canDecide}
				onPrevious={vi.fn()}
				onSkip={vi.fn()}
				onClose={vi.fn()}
			/>,
		);

		expect(screen.getByRole('button', { name: /Previous/ })).toHaveProperty('disabled', true);
		expect(screen.getByRole('button', { name: /Approve/ })).toHaveProperty('disabled', decideDisabled);
		expect(screen.getByRole('button', { name: /Decline/ })).toHaveProperty('disabled', decideDisabled);
	});
});

describe('remainingReviewItems', () => {
	it('returns the items after the current one', () => {
		const items = ['a', 'b', 'c'].map((id) => notificationFeedItem(id));

		expect(remainingReviewItems(items, 'b').map((entry) => entry.id)).toEqual(['c']);
	});
});
