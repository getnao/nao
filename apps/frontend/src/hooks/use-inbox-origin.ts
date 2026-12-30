import { useNavigate, useRouterState } from '@tanstack/react-router';

import type { HistoryState } from '@tanstack/react-router';

/**
 * Where in the inbox a page was opened from. Going back returns to that exact entry: the item in the list, or the
 * card under review, in which case Inbox leads to the list instead. It navigates there rather than going back in
 * history, since the page may have led on to others in between.
 */
export function useInboxOrigin() {
	const navigate = useNavigate();
	const origin = useRouterState({ select: (state) => state.location.state.fromInbox });

	if (!origin) {
		return null;
	}
	const goToInbox = () => navigate({ to: '/inbox', search: { item: origin.item } });
	if (!origin.review) {
		return { goToInbox, goToReview: undefined };
	}
	return { goToInbox, goToReview: () => navigate({ to: '/inbox', search: origin }) };
}

/** Keeps the way back to the inbox on a page reached from one opened from it. */
export function keepInboxOrigin(state: HistoryState): HistoryState {
	return { fromInbox: state.fromInbox };
}
