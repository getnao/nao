import { Loader2, RotateCw, TriangleAlert } from 'lucide-react';

import { Button } from '@/components/button';
import { Message } from '@/components/message';
import { Panel, ScreenLayout } from '@/components/screen-layout';
import { useAction } from '@/hooks/use-action';
import { selectServer } from '@/lib/commands';
import { navigateTo } from '@/lib/routes';
import { displayLocation, type Server } from '@/lib/servers';

export function SettingUp() {
	return (
		<ScreenLayout
			title='Setting up nao on this computer'
			description='First time only: the app downloads nao and the Python it runs on into its own folder. This takes a minute or two.'
		>
			<div className='flex justify-center'>
				<Loader2 className='size-6 animate-spin text-violet' />
			</div>
		</ScreenLayout>
	);
}

export function LocalProjectError({
	serverId,
	server,
	message,
}: {
	serverId: string;
	server: Server | undefined;
	message: string;
}) {
	const retry = useAction(selectServer);

	return (
		<ScreenLayout
			title={`Couldn't start ${server?.name ?? 'the project'}`}
			description={server ? displayLocation(server) : undefined}
		>
			<Panel>
				<div className='flex items-start gap-3 text-sm'>
					<TriangleAlert className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
					<pre className='max-h-64 min-w-0 flex-1 overflow-auto font-sans text-sm whitespace-pre-wrap'>
						{message || 'nao stopped unexpectedly.'}
					</pre>
				</div>
				{retry.error && <Message tone='error'>{retry.error}</Message>}
				<div className='flex justify-end gap-2'>
					<Button variant='outline' onClick={() => navigateTo({ name: 'servers' })}>
						Back
					</Button>
					<Button onClick={() => retry.run(serverId)} isLoading={retry.isPending}>
						<RotateCw />
						Try again
					</Button>
				</div>
			</Panel>
		</ScreenLayout>
	);
}
