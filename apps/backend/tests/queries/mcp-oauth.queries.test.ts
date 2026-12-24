import '../../src/env';

import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	countMcpConnectedUsers,
	disconnectMcpUser,
	expireMcpUserToken,
	getMcpOAuthClient,
	getMcpUserConnection,
	getMcpUserToken,
	renewMcpUserTokens,
	saveMcpCodeVerifier,
	saveMcpUserTokens,
	setMcpDiscoveryUser,
	upsertMcpOAuthClient,
} from '../../src/queries/mcp-oauth.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_ID = 'mcp-oauth-project';
const ADMIN_ID = 'mcp-oauth-admin';
const MEMBER_ID = 'mcp-oauth-member';
const EXPIRED_ID = 'mcp-oauth-expired';
const HOUR_MS = 60 * 60 * 1000;

describe('MCP user connections', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: ADMIN_ID, name: 'Admin', email: 'mcp-admin@example.com' },
			{ id: MEMBER_ID, name: 'Member', email: 'mcp-member@example.com' },
		]);
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Project', type: 'local', path: '/tmp/mcp-oauth' });
	});

	beforeEach(async () => {
		await db.delete(s.mcpUserToken).execute();
		await upsertMcpOAuthClient(PROJECT_ID, 'linear', { clientId: 'client', clientSecret: null, clientData: null });
	});

	afterAll(async () => {
		await db.delete(s.project).execute();
		await db.delete(s.user).execute();
	});

	it.each([
		['a token that never expires', { refreshToken: null, expiresAt: null }, true, false],
		['a token still valid', { refreshToken: null, expiresAt: hoursFromNow(1) }, true, false],
		['an old token that can be refreshed', { refreshToken: 'refresh', expiresAt: hoursFromNow(-1) }, true, false],
		['an old token that cannot be refreshed', { refreshToken: null, expiresAt: hoursFromNow(-1) }, false, true],
	])('reads %s', async (_label, token, isConnected, isExpired) => {
		await connect(ADMIN_ID, token);

		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toMatchObject({
			isConnected,
			isExpired,
		});
		await expect(countMcpConnectedUsers(PROJECT_ID)).resolves.toEqual(new Map(isConnected ? [['linear', 1]] : []));
	});

	it('does not read an abandoned first sign-in as an expired one', async () => {
		await saveMcpCodeVerifier(MEMBER_ID, PROJECT_ID, 'linear', 'verifier');

		await expect(getMcpUserConnection(MEMBER_ID, PROJECT_ID, 'linear')).resolves.toMatchObject({
			isConnected: false,
			isExpired: false,
		});
		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toBeNull();
	});

	it('asks to sign in again once the provider refuses the token, until the user does', async () => {
		await connect(ADMIN_ID, { refreshToken: 'refresh', expiresAt: null });
		await expireMcpUserToken(ADMIN_ID, PROJECT_ID, 'linear');
		await saveMcpCodeVerifier(ADMIN_ID, PROJECT_ID, 'linear', 'verifier');

		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toMatchObject({
			isConnected: false,
			isExpired: true,
		});
		await expect(countMcpConnectedUsers(PROJECT_ID)).resolves.toEqual(new Map());

		await connect(ADMIN_ID);
		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toMatchObject({
			isConnected: true,
			isExpired: false,
		});
	});

	it('hands tool discovery to another connected user when its owner disconnects', async () => {
		await db.insert(s.user).values({ id: EXPIRED_ID, name: 'Expired', email: 'mcp-expired@example.com' });
		await connect(ADMIN_ID);
		await connect(MEMBER_ID);
		await connect(EXPIRED_ID, { refreshToken: null, expiresAt: hoursFromNow(-1) });
		await setMcpDiscoveryUser(PROJECT_ID, 'linear', ADMIN_ID);
		await expect(countMcpConnectedUsers(PROJECT_ID)).resolves.toEqual(new Map([['linear', 2]]));

		await disconnectMcpUser(ADMIN_ID, PROJECT_ID, 'linear');
		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toBeNull();
		await expect(discoveryUser()).resolves.toBe(MEMBER_ID);

		await disconnectMcpUser(MEMBER_ID, PROJECT_ID, 'linear');
		await expect(discoveryUser()).resolves.toBeNull();
	});

	it.each([
		['renews the sign-in it started from', async () => undefined, true, true],
		[
			'does not bring back an account disconnected meanwhile',
			() => disconnectMcpUser(ADMIN_ID, PROJECT_ID, 'linear'),
			false,
			undefined,
		],
		[
			'does not replace a newer sign-in',
			() => connect(ADMIN_ID, { refreshToken: 'newer', expiresAt: hoursFromNow(-1) }),
			false,
			false,
		],
	])('a token refresh %s', async (_label, happensMeanwhile, isRenewed, isRotated) => {
		await connect(ADMIN_ID, { refreshToken: 'used', expiresAt: hoursFromNow(-1) });
		await happensMeanwhile();

		await expect(
			renewMcpUserTokens(ADMIN_ID, PROJECT_ID, 'linear', 'used', {
				accessToken: 'fresh',
				refreshToken: 'rotated',
				expiresAt: null,
				scope: null,
			}),
		).resolves.toBe(isRenewed);

		const token = await getMcpUserToken(ADMIN_ID, PROJECT_ID, 'linear');
		expect(token ? token.refreshToken === 'rotated' : undefined).toBe(isRotated);
	});

	it('leaves tool discovery alone when another user disconnects', async () => {
		await connect(ADMIN_ID);
		await connect(MEMBER_ID);
		await setMcpDiscoveryUser(PROJECT_ID, 'linear', ADMIN_ID);

		await disconnectMcpUser(MEMBER_ID, PROJECT_ID, 'linear');

		await expect(discoveryUser()).resolves.toBe(ADMIN_ID);
		await expect(getMcpUserConnection(ADMIN_ID, PROJECT_ID, 'linear')).resolves.toMatchObject({
			isConnected: true,
		});
	});
});

function connect(
	userId: string,
	token: { refreshToken: string | null; expiresAt: Date | null } = { refreshToken: null, expiresAt: null },
): Promise<void> {
	return saveMcpUserTokens(userId, PROJECT_ID, 'linear', { accessToken: 'access', scope: null, ...token });
}

async function discoveryUser(): Promise<string | null | undefined> {
	return (await getMcpOAuthClient(PROJECT_ID, 'linear'))?.discoveryUserId;
}

function hoursFromNow(hours: number): Date {
	return new Date(Date.now() + hours * HOUR_MS);
}
