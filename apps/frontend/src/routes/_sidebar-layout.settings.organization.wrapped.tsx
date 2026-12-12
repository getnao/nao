import { createFileRoute } from '@tanstack/react-router';

import { OrgWrappedMembers } from '@/components/settings/org-wrapped-members';
import { OrgWrappedPreview } from '@/components/settings/org-wrapped-preview';
import { OrgWrappedSettings } from '@/components/settings/org-wrapped-settings';
import { SettingsPageWrapper } from '@/components/ui/settings-card';
import { requireOrganizationAdmin } from '@/lib/route-guards';

export const Route = createFileRoute('/_sidebar-layout/settings/organization/wrapped')({
	beforeLoad: requireOrganizationAdmin,
	staticData: {
		title: 'Wrapped',
	},
	component: OrganizationWrappedPage,
});

function OrganizationWrappedPage() {
	return (
		<SettingsPageWrapper wide>
			<div className='flex flex-col gap-5'>
				<div>
					<h1 className='text-lg font-semibold text-foreground'>Wrapped</h1>
					<p className='text-sm text-muted-foreground'>
						Each member gets a story of their year: messages, favourite data, rhythm and awards.
					</p>
				</div>
				<div className='flex flex-col gap-12'>
					<OrgWrappedSettings />
					<OrgWrappedMembers />
					{import.meta.env.DEV && <OrgWrappedPreview />}
				</div>
			</div>
		</SettingsPageWrapper>
	);
}
