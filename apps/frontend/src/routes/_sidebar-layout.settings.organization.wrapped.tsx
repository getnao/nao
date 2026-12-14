import { createFileRoute } from '@tanstack/react-router';

import { requireOrganizationAdmin } from '@/lib/route-guards';
import { WrappedSettingsPage } from '@/wrapped/settings-page';

export const Route = createFileRoute('/_sidebar-layout/settings/organization/wrapped')({
	beforeLoad: requireOrganizationAdmin,
	staticData: {
		title: 'Wrapped',
	},
	component: WrappedSettingsPage,
});
