import { createFileRoute } from '@tanstack/react-router';

import { requireOrganizationAdmin } from '@/lib/route-guards';
import { WrappedSettingsPage } from '@/wrapped/settings-page';

export const Route = createFileRoute('/_sidebar-layout/settings/organization/analysed')({
	beforeLoad: requireOrganizationAdmin,
	staticData: {
		title: 'Analysed',
	},
	component: WrappedSettingsPage,
});
