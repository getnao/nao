import { createFileRoute, redirect } from '@tanstack/react-router';

/** Keeps the links shared before Wrapped was renamed Analysed working. */
export const Route = createFileRoute('/wrapped')({
	beforeLoad: () => {
		throw redirect({ to: '/analysed', replace: true });
	},
});
