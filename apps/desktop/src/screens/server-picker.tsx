import { ChevronRight, Cloud, FolderOpen, Laptop, Plus, Server as ServerIcon, Trash2 } from 'lucide-react';
import { type ReactNode, useState } from 'react';

import { Button } from '@/components/button';
import { Message } from '@/components/message';
import { ScreenLayout } from '@/components/screen-layout';
import { useAction } from '@/hooks/use-action';
import { addLocalProject, removeServer, selectServer } from '@/lib/commands';
import { navigateTo } from '@/lib/routes';
import {
	displayLocation,
	formatLastUsed,
	isInsecureServerUrl,
	isLocalProject,
	type Server,
	sortServers,
} from '@/lib/servers';

export function ServerPicker({
	servers,
	loadError,
	onServersChanged,
}: {
	servers: Server[] | undefined;
	loadError?: string;
	onServersChanged: () => Promise<void>;
}) {
	const select = useAction(selectServer);
	const remove = useAction(async (id: string) => {
		await removeServer(id);
		await onServersChanged();
	});
	const openProject = useAction(async () => {
		const project = await addLocalProject();
		if (project) {
			await onServersChanged();
			await selectServer(project.id);
		}
	});
	const error = loadError ?? select.error ?? remove.error ?? openProject.error;
	const sorted = sortServers(servers ?? []);
	const isBusy = select.isPending || openProject.isPending;

	const renderRow = (server: Server) => (
		<ServerRow
			key={server.id}
			server={server}
			disabled={isBusy}
			onSelect={() => select.run(server.id)}
			onRemove={() => remove.run(server.id)}
		/>
	);

	return (
		<ScreenLayout title='Where do you want to use nao?'>
			<Section
				title='On this computer'
				description='Open a folder where you ran nao init. The app installs and runs nao for you.'
			>
				<div className='flex flex-col gap-2' data-testid='local-project-list'>
					{sorted.filter(isLocalProject).map(renderRow)}
				</div>
				<Button variant='outline' onClick={() => openProject.run()} isLoading={openProject.isPending}>
					<FolderOpen />
					Open a project folder
				</Button>
			</Section>
			<Section title='On a server' description='nao Cloud, or the nao server of your company.'>
				<div className='flex flex-col gap-2' data-testid='server-list'>
					{sorted.filter((server) => !isLocalProject(server)).map(renderRow)}
				</div>
				<Button variant='outline' onClick={() => navigateTo({ name: 'add-server' })}>
					<Plus />
					Add a server
				</Button>
			</Section>
			{error && <Message tone='error'>{error}</Message>}
		</ScreenLayout>
	);
}

function Section({ title, description, children }: { title: string; description: string; children: ReactNode }) {
	return (
		<section className='flex flex-col gap-3'>
			<div className='flex flex-col gap-1'>
				<h2 className='text-sm font-medium'>{title}</h2>
				<p className='text-xs text-muted-foreground'>{description}</p>
			</div>
			{children}
		</section>
	);
}

function ServerRow({
	server,
	disabled,
	onSelect,
	onRemove,
}: {
	server: Server;
	disabled: boolean;
	onSelect: () => void;
	onRemove: () => void;
}) {
	const [isConfirmingRemoval, setIsConfirmingRemoval] = useState(false);
	const Icon = serverIcon(server);

	return (
		<div className='group flex items-center gap-1 rounded-xl border border-border bg-card pr-2 shadow-sm'>
			<button
				type='button'
				disabled={disabled}
				onClick={onSelect}
				className='flex min-w-0 flex-1 cursor-pointer items-center gap-3 rounded-xl p-4 text-left outline-none focus-visible:ring-2 focus-visible:ring-violet/50 disabled:cursor-default'
			>
				<Icon className='size-5 shrink-0 text-violet' />
				<span className='flex min-w-0 flex-1 flex-col'>
					<span className='truncate text-sm font-medium'>{server.name}</span>
					<span className='truncate text-xs text-muted-foreground'>
						{displayLocation(server)} · {formatLastUsed(server.lastUsedAt, Date.now())}
					</span>
				</span>
				{isInsecureServerUrl(server.url) && (
					<span className='rounded-full bg-warning/10 px-2 py-0.5 text-xs text-warning'>Not secure</span>
				)}
				<ChevronRight className='size-4 shrink-0 text-muted-foreground' />
			</button>
			{!server.builtIn &&
				(isConfirmingRemoval ? (
					<Button variant='destructive' className='h-8 px-2' onClick={onRemove}>
						Remove
					</Button>
				) : (
					<Button
						variant='ghost'
						className='h-8 w-8 px-0'
						aria-label={`Remove ${server.name}`}
						onClick={() => setIsConfirmingRemoval(true)}
					>
						<Trash2 />
					</Button>
				))}
		</div>
	);
}

function serverIcon(server: Server) {
	if (isLocalProject(server)) {
		return Laptop;
	}
	return server.builtIn ? Cloud : ServerIcon;
}
