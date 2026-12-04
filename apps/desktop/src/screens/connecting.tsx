import { Loader2 } from 'lucide-react';

import { ScreenLayout } from '@/components/screen-layout';
import { displayLocation, isLocalProject, type Server } from '@/lib/servers';

export function Connecting({ server }: { server: Server | undefined }) {
	return (
		<ScreenLayout title={connectingTitle(server)} description={server ? displayLocation(server) : undefined}>
			<div className='flex justify-center'>
				<Loader2 className='size-6 animate-spin text-violet' />
			</div>
		</ScreenLayout>
	);
}

function connectingTitle(server: Server | undefined): string {
	if (!server) {
		return 'Connecting';
	}
	return isLocalProject(server) ? `Starting ${server.name}` : `Connecting to ${server.name}`;
}
