import { createFileRoute } from '@tanstack/react-router';

import type { WrappedSearch } from '@/wrapped/deck-page';
import { WrappedDeckPage } from '@/wrapped/deck-page';

export const Route = createFileRoute('/analysed')({
	/** `member` lets an org admin watch a member's Analysed from the settings, `slide` opens it on a slide id such as `chart`. */
	validateSearch: (search: Record<string, unknown>): WrappedSearch => ({
		...(typeof search.member === 'string' && { member: search.member }),
		...(typeof search.slide === 'string' && { slide: search.slide }),
	}),
	component: WrappedRoute,
});

function WrappedRoute() {
	const search = Route.useSearch();
	return <WrappedDeckPage {...search} />;
}
