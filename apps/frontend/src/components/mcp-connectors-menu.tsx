import { useNavigate } from '@tanstack/react-router';
import { Check, LayoutGrid, Settings } from 'lucide-react';
import type { McpServerStatus } from '@nao/shared';
import { useMcpConnect } from '@/components/mcp-connection-row';
import { McpServerIcon } from '@/components/mcp-server-icon';
import {
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { useMcpContext } from '@/contexts/mcp';
import { useIsMobile } from '@/hooks/use-is-mobile';
import {
	getMcpConnectionName,
	getMcpConnectionState,
	isMcpSignInExpired,
	isMcpUsable,
	needsMcpSignIn,
} from '@/lib/mcp-connection';
import { cn } from '@/lib/utils';

/** The connectors inside the "+" menu. A phone has no room for a submenu, so it opens the page instead. */
export function McpConnectorsSubmenu({ onDisconnect }: { onDisconnect: (server: McpServerStatus) => void }) {
	const { servers, hasExpired } = useMcpConnectors();
	const isMobile = useIsMobile();
	const navigate = useNavigate();
	if (servers.length === 0) {
		return null;
	}
	const label = (
		<>
			<LayoutGrid />
			Connectors
			{hasExpired && <AttentionDot />}
		</>
	);
	if (isMobile) {
		return <DropdownMenuItem onSelect={() => navigate({ to: '/settings/connectors' })}>{label}</DropdownMenuItem>;
	}

	return (
		<DropdownMenuSub>
			<DropdownMenuSubTrigger>{label}</DropdownMenuSubTrigger>
			<DropdownMenuSubContent collisionPadding={12} className='max-h-80 w-56'>
				<McpConnectorItems servers={servers} onDisconnect={onDisconnect} />
			</DropdownMenuSubContent>
		</DropdownMenuSub>
	);
}

/** Shown in the composer only while a sign-in is expired: names the connector and fixes it in one click. */
export function McpReconnectShortcut() {
	const expiredServer = useMcpConnectors().servers.find(isMcpSignInExpired);
	return expiredServer ? <ReconnectButton key={expiredServer.name} server={expiredServer} /> : null;
}

function ReconnectButton({ server }: { server: McpServerStatus }) {
	const { connect, isConnecting, error } = useMcpConnect(server);
	return (
		<button
			type='button'
			disabled={isConnecting}
			onClick={connect}
			title={error}
			className='inline-flex h-7 cursor-pointer items-center gap-1.5 rounded-full px-2 text-[13px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
		>
			{isConnecting ? <Spinner className='size-3.5' /> : <AttentionDot />}
			{error && !isConnecting ? 'Sign-in failed, try again' : `Reconnect ${getMcpConnectionName(server.name)}`}
		</button>
	);
}

function McpConnectorItems({
	servers,
	onDisconnect,
}: {
	servers: McpServerStatus[];
	onDisconnect: (server: McpServerStatus) => void;
}) {
	const navigate = useNavigate();
	return (
		<>
			{servers.map((server) =>
				needsMcpSignIn(server) ? (
					<SignInItem key={server.name} server={server} />
				) : (
					<ReadyItem key={server.name} server={server} onDisconnect={onDisconnect} />
				),
			)}
			<DropdownMenuSeparator />
			<DropdownMenuItem onSelect={() => navigate({ to: '/settings/connectors' })}>
				<Settings />
				Manage connectors
			</DropdownMenuItem>
		</>
	);
}

/** At rest only a check; what can be done with the connector shows on the highlighted row. */
function ReadyItem({
	server,
	onDisconnect,
}: {
	server: McpServerStatus;
	onDisconnect: (server: McpServerStatus) => void;
}) {
	const state = getMcpConnectionState(server);
	const isOwn = state === 'connected';
	return (
		<DropdownMenuItem
			className={cn('group/item', !isOwn && 'cursor-default')}
			onSelect={(event) => (isOwn ? onDisconnect(server) : event.preventDefault())}
		>
			<ConnectorName server={server} />
			<span className='ml-auto shrink-0 whitespace-nowrap text-muted-foreground'>
				<span className='hidden text-xs group-focus/item:inline'>
					{isOwn ? 'Disconnect' : state === 'shared' ? 'Shared' : 'Not responding'}
				</span>
				{state === 'unavailable' ? (
					<span
						role='img'
						aria-label='Not responding'
						className='block size-1.5 rounded-full bg-red-500 group-focus/item:hidden'
					/>
				) : (
					<Check className='size-3.5 group-focus/item:hidden' aria-label='Connected' />
				)}
			</span>
		</DropdownMenuItem>
	);
}

function SignInItem({ server }: { server: McpServerStatus }) {
	const { connect, isConnecting, error } = useMcpConnect(server);
	const isExpired = isMcpSignInExpired(server);
	const connectInPlace = (event: Event) => {
		event.preventDefault();
		connect();
	};

	return (
		<DropdownMenuItem className='group/item' disabled={isConnecting} onSelect={connectInPlace} title={error}>
			<ConnectorName server={server} isDimmed />
			<span
				className={cn(
					'ml-auto shrink-0 whitespace-nowrap text-xs',
					error || isExpired
						? 'text-amber-600 dark:text-amber-500'
						: 'text-muted-foreground group-focus/item:text-foreground',
				)}
			>
				{isConnecting ? <Spinner className='size-3.5' /> : getSignInLabel(isExpired, error)}
			</span>
		</DropdownMenuItem>
	);
}

const getSignInLabel = (isExpired: boolean, error?: string): string => {
	if (error) {
		return 'Failed, try again';
	}
	return isExpired ? 'Reconnect' : 'Connect';
};

function ConnectorName({ server, isDimmed }: { server: McpServerStatus; isDimmed?: boolean }) {
	return (
		<>
			<McpServerIcon server={server.name} className={cn('size-4', isDimmed && 'opacity-50 grayscale')} />
			<span className='truncate'>{getMcpConnectionName(server.name)}</span>
		</>
	);
}

function AttentionDot() {
	return <span className='size-1.5 shrink-0 rounded-full bg-amber-500' />;
}

const useMcpConnectors = () => {
	const servers = (useMcpContext().servers ?? []).filter(isMcpUsable);
	return { servers, hasExpired: servers.some(isMcpSignInExpired) };
};
