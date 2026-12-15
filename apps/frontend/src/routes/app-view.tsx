import { useMutation } from '@tanstack/react-query';
import { createFileRoute, Outlet } from '@tanstack/react-router';
import { useEffect, useState } from 'react';

import { Spinner } from '@/components/ui/spinner';
import { setMcpAppSession, takeEntryCodeFromLocation, useMcpAppViewer } from '@/lib/mcp-app-session';
import { trpc } from '@/main';

export const Route = createFileRoute('/app-view')({
	component: McpAppLayout,
});

const EXPIRED_MESSAGE = 'This nao session has ended. Open nao again from the conversation.';

/** The signed-in nao page an MCP client opens in its app view, on a short session limited to one project. */
function McpAppLayout() {
	const viewer = useMcpAppViewer();
	const [hasExpired, setHasExpired] = useState(false);
	const exchange = useMutation(
		trpc.mcpApp.exchangeEntryCode.mutationOptions({
			onSuccess: ({ token, expiresAt, user }) => {
				setMcpAppSession({ token, viewer: user });
				window.setTimeout(() => endSession(setHasExpired), new Date(expiresAt).getTime() - Date.now());
			},
		}),
	);
	const { mutate } = exchange;

	useEffect(() => {
		const code = takeEntryCodeFromLocation();
		if (code) {
			mutate({ code });
		}
	}, [mutate]);

	if (viewer) {
		return (
			<div className='flex h-screen min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground antialiased'>
				<Outlet />
			</div>
		);
	}
	if (exchange.isPending) {
		return (
			<div className='flex h-screen items-center justify-center'>
				<Spinner />
			</div>
		);
	}
	return (
		<div className='flex h-screen items-center justify-center px-4 text-center text-sm text-muted-foreground'>
			{hasExpired ? EXPIRED_MESSAGE : (exchange.error?.message ?? EXPIRED_MESSAGE)}
		</div>
	);
}

function endSession(setHasExpired: (hasExpired: boolean) => void) {
	setMcpAppSession(null);
	setHasExpired(true);
}
