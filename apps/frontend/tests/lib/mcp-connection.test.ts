import { describe, expect, it } from 'vitest';

import type { McpServerStatus } from '@nao/shared';

import { getMcpConnectionDetail, getMcpConnectionName, getMcpConnectionState } from '@/lib/mcp-connection';

const createServer = (overrides: Partial<McpServerStatus>): McpServerStatus => ({
	name: 'linear',
	transport: 'http',
	enabled: true,
	discovered: true,
	connectionOk: true,
	oauth: true,
	oauthConnected: false,
	oauthExpired: false,
	toolCount: 0,
	enabledToolCount: 0,
	tools: [],
	specPath: 'agent/mcps/linear',
	...overrides,
});

describe('MCP connection', () => {
	it.each([
		[{ oauthConnected: true }, 'connected', 'Connected'],
		[
			{ oauthConnected: true, connectedAt: new Date(2020, 2, 4, 12).toISOString() },
			'connected',
			'Connected since 4 Mar',
		],
		[{ oauthExpired: true }, 'expired', 'Sign-in expired'],
		[{}, 'signed-out', 'Not connected'],
		[{ oauth: false }, 'shared', 'Ready, no sign-in needed'],
		[{ oauth: false, error: 'refused' }, 'unavailable', 'Not responding, ask an admin'],
	] as const)('describes %o as %s', (overrides, state, detail) => {
		const server = createServer(overrides);

		expect(getMcpConnectionState(server)).toBe(state);
		expect(getMcpConnectionDetail(server)).toBe(detail);
	});

	it.each([
		['monday-mcp', 'Monday'],
		['google_drive', 'Google drive'],
		['mcp', 'Mcp'],
	])('names %s as %s', (server, name) => {
		expect(getMcpConnectionName(server)).toBe(name);
	});
});
