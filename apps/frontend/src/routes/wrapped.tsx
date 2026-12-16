import { createFileRoute, redirect } from '@tanstack/react-router';

import { parseWrappedSearch } from '@/wrapped/deck-page';

/** Keeps the links shared before Wrapped was renamed Analysed working. */
export const Route = createFileRoute('/wrapped')({
	validateSearch: parseWrappedSearch,
	beforeLoad: ({ search }) => {
		throw redirect({ to: '/analysed', search, replace: true });
	},
});
