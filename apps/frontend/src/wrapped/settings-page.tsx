import { useQuery } from '@tanstack/react-query';

import { SettingsPageWrapper } from '@/components/ui/settings-card';
import { trpc } from '@/main';
import { WrappedArtwork } from '@/wrapped/artwork';
import { OrgWrappedMembers } from '@/wrapped/org-members';
import { OrgWrappedSettings } from '@/wrapped/org-settings';
import { WRAPPED_YEAR } from '@/wrapped/utils';

export function WrappedSettingsPage() {
	const availability = useQuery(trpc.wrapped.getAvailability.queryOptions());
	return (
		<SettingsPageWrapper wide>
			<div className='flex flex-col gap-8'>
				<header className='relative isolate overflow-hidden rounded-2xl px-6 py-7 text-white md:px-8'>
					<WrappedArtwork variant='settings' />
					<h1 className='relative font-borna text-3xl font-bold tracking-tight md:text-4xl'>
						Analysed <em className='text-[#9cffe4]'>{WRAPPED_YEAR}</em>
					</h1>
					<p className='relative mt-2 max-w-sm text-sm text-white/85 sm:w-1/2'>
						Each member gets a personal recap of their messages, favourite data, rhythm and awards.
					</p>
				</header>
				<OrgWrappedSettings />
				{availability.data?.enabled && <OrgWrappedMembers />}
			</div>
		</SettingsPageWrapper>
	);
}
