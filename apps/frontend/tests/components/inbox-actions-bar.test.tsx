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

	it.each([
		{ count: 1, countLabel: '1 action', buttonLabel: 'Review' },
		{ count: 2, countLabel: '2 actions', buttonLabel: 'Review one by one' },
	])('offers review with $count waiting', ({ count, countLabel, buttonLabel }) => {
		const onReview = vi.fn();
		render(<InboxActionsBar count={count} onReview={onReview} />);

		fireEvent.click(screen.getByRole('button', { name: buttonLabel }));

		expect(screen.getByText(countLabel)).toBeDefined();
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
