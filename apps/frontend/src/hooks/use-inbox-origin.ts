import { useNavigate, useRouter, useRouterState } from '@tanstack/react-router';

/**
 * Where in the inbox a page was opened from. Going back returns to that exact entry: the item in the list, or the
 * card under review, in which case Inbox leads to the list instead.
 */
export function useInboxOrigin() {
	const router = useRouter();
	const navigate = useNavigate();
	const origin = useRouterState({ select: (state) => state.location.state.fromInbox });

	if (!origin) {
		return null;
	}
	const goBack = () => router.history.back();
	if (!origin.review) {
		return { goToInbox: goBack, goToReview: undefined };
	}
	return { goToInbox: () => navigate({ to: '/inbox', search: { item: origin.item } }), goToReview: goBack };
}
