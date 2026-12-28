import { useMutation } from '@tanstack/react-query';
import { useState } from 'react';
import type { McpServerStatus } from '@nao/shared';
import type { McpConnectionState } from '@/lib/mcp-connection';
import { McpServerIcon } from '@/components/mcp-server-icon';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { useMcpContext } from '@/contexts/mcp';
import {
	getMcpConnectionDetail,
	getMcpConnectionName,
	getMcpConnectionState,
	needsMcpSignIn,
} from '@/lib/mcp-connection';
import { openMcpConnectPopup } from '@/lib/mcp-oauth';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

const DOT_CLASS: Record<McpConnectionState, string> = {
	connected: 'bg-green-500',
	shared: 'bg-green-500',
	expired: 'bg-amber-500',
	'signed-out': 'bg-muted-foreground/40',
	unavailable: 'bg-red-500',
};

export function McpConnectionRow({ server, className }: { server: McpServerStatus; className?: string }) {
	const state = getMcpConnectionState(server);
	const { connect, isConnecting, error } = useMcpConnect(server);

	return (
		<div className={cn('flex items-center gap-3', className)}>
			<div className='flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background'>
				<McpServerIcon server={server.name} className='size-4' />
			</div>
			<div className='min-w-0 flex-1'>
				<p className='truncate text-sm font-medium text-foreground'>{getMcpConnectionName(server.name)}</p>
				<p className='flex items-center gap-1.5 text-xs text-muted-foreground'>
					<span className={cn('size-1.5 shrink-0 rounded-full', DOT_CLASS[state])} />
					<span
						className={cn(
							'truncate',
							state === 'expired' && 'text-amber-600 dark:text-amber-500',
							error && 'text-red-600 dark:text-red-400',
						)}
						title={error}
					>
						{error ?? getMcpConnectionDetail(server)}
					</span>
				</p>
			</div>
			{state === 'connected' && <DisconnectButton server={server} />}
			{needsMcpSignIn(server) && (
				<Button
					variant={state === 'expired' ? 'default' : 'outline'}
					size='sm'
					className='rounded-full'
					disabled={isConnecting}
					onClick={connect}
				>
					{isConnecting ? 'Connecting…' : state === 'expired' ? 'Reconnect' : 'Connect'}
				</Button>
			)}
		</div>
	);
}

function DisconnectButton({ server }: { server: McpServerStatus }) {
	const [isOpen, setIsOpen] = useState(false);

	return (
		<>
			<Button
				variant='ghost'
				size='sm'
				className='rounded-full text-muted-foreground'
				onClick={() => setIsOpen(true)}
			>
				Disconnect
			</Button>
			<McpDisconnectDialog server={isOpen ? server : null} onClose={() => setIsOpen(false)} />
		</>
	);
}

export function McpDisconnectDialog({ server, onClose }: { server: McpServerStatus | null; onClose: () => void }) {
	const { refresh } = useMcpContext();
	const disconnection = useMutation(trpc.mcp.disconnect.mutationOptions({ onSuccess: refresh }));
	if (!server) {
		return null;
	}
	const name = getMcpConnectionName(server.name);

	const close = () => {
		disconnection.reset();
		onClose();
	};

	return (
		<ConfirmationDialog
			open
			onOpenChange={close}
			title={`Disconnect ${name}?`}
			description={getDisconnectDescription(name, server.automationCount ?? 0)}
			confirmLabel='Disconnect'
			onConfirm={() => disconnection.mutate({ serverName: server.name }, { onSuccess: close })}
			isPending={disconnection.isPending}
			error={disconnection.error?.message}
		/>
	);
}

export const useMcpConnect = (server: McpServerStatus) => {
	const { refresh } = useMcpContext();
	const [isConnecting, setIsConnecting] = useState(false);
	const [error, setError] = useState<string>();

	const connect = async () => {
		setIsConnecting(true);
		const result = await openMcpConnectPopup(server.name);
		setError(result.connected ? undefined : result.error);
		await refresh();
		setIsConnecting(false);
	};

	return { connect, isConnecting, error };
};

const getDisconnectDescription = (name: string, automationCount: number): string => {
	const base = `nao forgets your ${name} sign-in and can’t use it in your chats. Past answers stay, and your teammates keep their own connections.`;
	if (automationCount === 0) {
		return base;
	}
	const automations =
		automationCount === 1 ? '1 of your automations uses' : `${automationCount} of your automations use`;
	return `${base} ${automations} ${name} and will lose access to it.`;
};
