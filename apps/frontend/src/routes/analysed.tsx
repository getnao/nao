import { createFileRoute } from '@tanstack/react-router';

import { parseWrappedSearch, WrappedDeckPage } from '@/wrapped/deck-page';

export const Route = createFileRoute('/analysed')({
	validateSearch: parseWrappedSearch,
	component: WrappedRoute,
});

function WrappedRoute() {
	const search = Route.useSearch();
	return <WrappedDeckPage {...search} />;
}
