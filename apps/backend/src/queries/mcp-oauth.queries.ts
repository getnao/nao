import { and, count, desc, eq, gt, isNotNull, isNull, ne, or, type SQL } from 'drizzle-orm';

import type { DBMcpOAuthClient, DBMcpUserToken } from '../db/abstractSchema';
import s from '../db/abstractSchema';
import { db } from '../db/db';

export const getMcpOAuthClient = async (projectId: string, serverName: string): Promise<DBMcpOAuthClient | null> => {
	const [row] = await db
		.select()
		.from(s.mcpOAuthClient)
		.where(and(eq(s.mcpOAuthClient.projectId, projectId), eq(s.mcpOAuthClient.serverName, serverName)))
		.execute();
	return row ?? null;
};

export const upsertMcpOAuthClient = async (
	projectId: string,
	serverName: string,
	values: { clientId: string; clientSecret: string | null; clientData: string | null },
): Promise<void> => {
	await db
		.insert(s.mcpOAuthClient)
		.values({ projectId, serverName, ...values, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: [s.mcpOAuthClient.projectId, s.mcpOAuthClient.serverName],
			set: { ...values, updatedAt: new Date() },
		})
		.execute();
};

export const setMcpDiscoveryUser = async (
	projectId: string,
	serverName: string,
	discoveryUserId: string | null,
): Promise<void> => {
	await db
		.update(s.mcpOAuthClient)
		.set({ discoveryUserId, updatedAt: new Date() })
		.where(and(eq(s.mcpOAuthClient.projectId, projectId), eq(s.mcpOAuthClient.serverName, serverName)))
		.execute();
};

export const claimMcpDiscoveryUser = async (
	projectId: string,
	serverName: string,
	userId: string,
): Promise<boolean> => {
	const client = await getMcpOAuthClient(projectId, serverName);
	if (!client || client.discoveryUserId) {
		return false;
	}
	await setMcpDiscoveryUser(projectId, serverName, userId);
	return true;
};

export const getMcpUserToken = async (
	userId: string,
	projectId: string,
	serverName: string,
): Promise<DBMcpUserToken | null> => {
	const [row] = await db
		.select()
		.from(s.mcpUserToken)
		.where(
			and(
				eq(s.mcpUserToken.userId, userId),
				eq(s.mcpUserToken.projectId, projectId),
				eq(s.mcpUserToken.serverName, serverName),
			),
		)
		.execute();
	return row ?? null;
};

export const saveMcpCodeVerifier = async (
	userId: string,
	projectId: string,
	serverName: string,
	codeVerifier: string,
): Promise<void> => {
	await db
		.insert(s.mcpUserToken)
		.values({ userId, projectId, serverName, codeVerifier, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: [s.mcpUserToken.userId, s.mcpUserToken.projectId, s.mcpUserToken.serverName],
			set: { codeVerifier, updatedAt: new Date() },
		})
		.execute();
};

interface McpTokenValues {
	accessToken: string;
	refreshToken: string | null;
	expiresAt: Date | null;
	scope: string | null;
}

export const saveMcpUserTokens = async (
	userId: string,
	projectId: string,
	serverName: string,
	values: McpTokenValues,
): Promise<void> => {
	await db
		.insert(s.mcpUserToken)
		.values({ userId, projectId, serverName, ...values, codeVerifier: null, updatedAt: new Date() })
		.onConflictDoUpdate({
			target: [s.mcpUserToken.userId, s.mcpUserToken.projectId, s.mcpUserToken.serverName],
			set: { ...values, codeVerifier: null, updatedAt: new Date() },
		})
		.execute();
};

/** Replaces the tokens a refresh started from, unless the user disconnected or signed in again while it ran. */
export const renewMcpUserTokens = async (
	userId: string,
	projectId: string,
	serverName: string,
	usedRefreshToken: string,
	values: McpTokenValues,
): Promise<boolean> => {
	const renewed = await db
		.update(s.mcpUserToken)
		.set({ ...values, updatedAt: new Date() })
		.where(
			and(
				eq(s.mcpUserToken.userId, userId),
				eq(s.mcpUserToken.projectId, projectId),
				eq(s.mcpUserToken.serverName, serverName),
				eq(s.mcpUserToken.refreshToken, usedRefreshToken),
			),
		)
		.returning({ userId: s.mcpUserToken.userId })
		.execute();
	return renewed.length > 0;
};

export const deleteMcpUserToken = async (userId: string, projectId: string, serverName: string): Promise<void> => {
	await db
		.delete(s.mcpUserToken)
		.where(
			and(
				eq(s.mcpUserToken.userId, userId),
				eq(s.mcpUserToken.projectId, projectId),
				eq(s.mcpUserToken.serverName, serverName),
			),
		)
		.execute();
};

/** Drops the credentials a provider stopped accepting, but keeps the row so the user is asked to sign in again. */
export const expireMcpUserToken = async (userId: string, projectId: string, serverName: string): Promise<void> => {
	const now = new Date();
	await db
		.update(s.mcpUserToken)
		.set({ accessToken: null, refreshToken: null, expiresAt: now, updatedAt: now })
		.where(
			and(
				eq(s.mcpUserToken.userId, userId),
				eq(s.mcpUserToken.projectId, projectId),
				eq(s.mcpUserToken.serverName, serverName),
			),
		)
		.execute();
};

export interface McpUserConnection {
	isConnected: boolean;
	/** The user signed in before, and has to do it again. */
	isExpired: boolean;
	connectedAt: Date;
}

export const getMcpUserConnection = async (
	userId: string,
	projectId: string,
	serverName: string,
): Promise<McpUserConnection | null> => {
	const row = await getMcpUserToken(userId, projectId, serverName);
	if (!row) {
		return null;
	}
	const isExpired = !row.refreshToken && !!row.expiresAt && row.expiresAt.getTime() <= Date.now();
	return { isConnected: !!row.accessToken && !isExpired, isExpired, connectedAt: row.createdAt };
};

/** How many users are signed in to each server of the project. */
export const countMcpConnectedUsers = async (projectId: string): Promise<Map<string, number>> => {
	const rows = await db
		.select({ serverName: s.mcpUserToken.serverName, users: count() })
		.from(s.mcpUserToken)
		.where(and(eq(s.mcpUserToken.projectId, projectId), isSignedIn()))
		.groupBy(s.mcpUserToken.serverName)
		.execute();
	return new Map(rows.map((row) => [row.serverName, row.users]));
};

/** Forgets the user's sign-in. When their account listed the server's tools, another signed-in user takes over. */
export const disconnectMcpUser = async (userId: string, projectId: string, serverName: string): Promise<void> => {
	await deleteMcpUserToken(userId, projectId, serverName);
	const client = await getMcpOAuthClient(projectId, serverName);
	if (client?.discoveryUserId !== userId) {
		return;
	}
	const [successor] = await db
		.select({ userId: s.mcpUserToken.userId })
		.from(s.mcpUserToken)
		.where(
			and(
				eq(s.mcpUserToken.projectId, projectId),
				eq(s.mcpUserToken.serverName, serverName),
				ne(s.mcpUserToken.userId, userId),
				isSignedIn(),
			),
		)
		.orderBy(desc(s.mcpUserToken.updatedAt))
		.limit(1)
		.execute();
	await setMcpDiscoveryUser(projectId, serverName, successor?.userId ?? null);
};

/** The rows `getMcpUserConnection` reads as connected. */
const isSignedIn = (): SQL | undefined =>
	and(
		isNotNull(s.mcpUserToken.accessToken),
		or(
			isNotNull(s.mcpUserToken.refreshToken),
			isNull(s.mcpUserToken.expiresAt),
			gt(s.mcpUserToken.expiresAt, new Date()),
		),
	);
