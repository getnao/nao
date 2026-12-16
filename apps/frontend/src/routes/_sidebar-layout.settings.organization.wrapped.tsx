import { createFileRoute, redirect } from '@tanstack/react-router';

/** Keeps the links shared before Wrapped was renamed Analysed working. */
export const Route = createFileRoute('/_sidebar-layout/settings/organization/wrapped')({
	beforeLoad: () => {
		throw redirect({ to: '/settings/organization/analysed', replace: true });
	},
});
