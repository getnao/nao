import { createFileRoute } from '@tanstack/react-router';
import { McpConnectionRow } from '@/components/mcp-connection-row';
import { SettingsCard, SettingsPageWrapper } from '@/components/ui/settings-card';
import { useMcpContext } from '@/contexts/mcp';
import { getMcpConnectionState } from '@/lib/mcp-connection';

export const Route = createFileRoute('/_sidebar-layout/settings/connectors')({
	component: ConnectorsPage,
	staticData: {
		title: 'Connectors',
	},
});

function ConnectorsPage() {
	const { servers } = useMcpContext();
	const enabledServers = (servers ?? []).filter((server) => server.enabled);
	const ownServers = enabledServers.filter((server) => server.oauth);
	const sharedServers = enabledServers.filter((server) => !server.oauth);
	const connectedCount = ownServers.filter((server) => getMcpConnectionState(server) === 'connected').length;

	return (
		<SettingsPageWrapper>
			<div className='flex flex-col gap-8'>
				<div>
					<h1 className='text-lg font-semibold text-foreground'>Connectors</h1>
					<p className='text-sm text-muted-foreground'>The apps nao can use when it answers you.</p>
				</div>
				{servers && enabledServers.length === 0 && (
					<p className='text-sm text-muted-foreground'>
						No connectors yet. An admin can add them for the whole project.
					</p>
				)}
				{ownServers.length > 0 && (
					<SettingsCard
						title='Your accounts'
						description={`nao acts with your own permissions in each app. ${connectedCount} of ${ownServers.length} connected.`}
						divide
					>
						{ownServers.map((server) => (
							<McpConnectionRow key={server.name} server={server} className='py-1' />
						))}
					</SettingsCard>
				)}
				{sharedServers.length > 0 && (
					<SettingsCard title='Shared by your project' description='Set up by an admin for everyone.' divide>
						{sharedServers.map((server) => (
							<McpConnectionRow key={server.name} server={server} className='py-1' />
						))}
					</SettingsCard>
				)}
			</div>
		</SettingsPageWrapper>
	);
}
