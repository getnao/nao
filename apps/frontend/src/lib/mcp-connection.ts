import type { McpServerStatus } from '@nao/shared';

export type McpConnectionState = 'connected' | 'expired' | 'signed-out' | 'shared' | 'unavailable';

export const getMcpConnectionState = (server: McpServerStatus): McpConnectionState => {
	if (server.oauth) {
		if (server.oauthConnected) {
			return 'connected';
		}
		return server.oauthExpired ? 'expired' : 'signed-out';
	}
	return server.error ? 'unavailable' : 'shared';
};

/** `monday-mcp` reads as "Monday": the config key is an admin's identifier, not a product name. */
export const getMcpConnectionName = (server: string): string => {
	const name = server.replace(/[-_]?mcp$/i, '').replace(/[-_]+/g, ' ') || server;
	return name.charAt(0).toUpperCase() + name.slice(1);
};

export const getMcpConnectionDetail = (server: McpServerStatus): string => {
	const details: Record<McpConnectionState, string> = {
		connected: `Connected${formatConnectedAt(server.connectedAt)}`,
		expired: 'Sign-in expired',
		'signed-out': 'Not connected',
		shared: 'Ready, no sign-in needed',
		unavailable: 'Not responding, ask an admin',
	};
	return details[getMcpConnectionState(server)];
};

const formatConnectedAt = (connectedAt?: string): string => {
	if (!connectedAt) {
		return '';
	}
	const date = new Date(connectedAt);
	const isToday = date.toDateString() === new Date().toDateString();
	return isToday ? ' today' : ` since ${date.toLocaleDateString('en-GB', { day: 'numeric', month: 'short' })}`;
};

/** Whether nao can use the server when it answers this user, once they are signed in. */
export const isMcpUsable = (server: McpServerStatus): boolean => server.enabled && server.usable !== false;

export const isMcpSignInExpired = (server: McpServerStatus): boolean => getMcpConnectionState(server) === 'expired';

export const needsMcpSignIn = (server: McpServerStatus): boolean =>
	['expired', 'signed-out'].includes(getMcpConnectionState(server));
