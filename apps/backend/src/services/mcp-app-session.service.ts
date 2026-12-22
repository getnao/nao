import crypto from 'node:crypto';

import type { User } from '../db/abstractSchema';
import * as mcpAppSessionQueries from '../queries/mcp-app-session.queries';
import { getMcpEndpointSettings } from '../queries/mcp-endpoint.queries';
import { getUserRoleInProject } from '../queries/project.queries';
import { getUser } from '../queries/user.queries';
import { hashKey } from './api-key.service';

const TOKEN_PREFIX = 'naoapp_';
const SECRET_BYTES = 32;
export const MCP_APP_CODE_TTL_MS = 60_000;
export const MCP_APP_SESSION_TTL_MS = 15 * 60_000;

export type McpAppSession = {
	user: User;
	projectId: string;
};

/** A one-time code the MCP app hands to the nao page, which swaps it for a session limited to this project. */
export async function createMcpAppEntryCode(userId: string, projectId: string): Promise<string> {
	await mcpAppSessionQueries.deleteExpiredMcpAppSessions(userId);
	const code = generateSecret();
	await mcpAppSessionQueries.insertMcpAppCode({
		userId,
		projectId,
		codeHash: hashKey(code),
		expiresAt: new Date(Date.now() + MCP_APP_CODE_TTL_MS),
	});
	return code;
}

export type McpAppSessionGrant = {
	token: string;
	expiresAt: Date;
	user: Pick<User, 'id' | 'name' | 'email'>;
	projectId: string;
};

export async function exchangeMcpAppEntryCode(code: string): Promise<McpAppSessionGrant | null> {
	const token = `${TOKEN_PREFIX}${generateSecret()}`;
	const expiresAt = new Date(Date.now() + MCP_APP_SESSION_TTL_MS);
	const redeemed = await mcpAppSessionQueries.redeemMcpAppCode(hashKey(code), hashKey(token), expiresAt);
	const session = redeemed ? await loadAllowedSession(redeemed.userId, redeemed.projectId) : null;
	if (!session) {
		return null;
	}
	const { id, name, email } = session.user;
	return { token, expiresAt, user: { id, name, email }, projectId: session.projectId };
}

/** The app session named by an `Authorization: Bearer naoapp_…` header, while its user may still use the project. */
export async function resolveMcpAppSession(authorization: string | null): Promise<McpAppSession | null> {
	const token = readMcpAppToken(authorization);
	if (!token) {
		return null;
	}
	const session = await mcpAppSessionQueries.getLiveMcpAppSessionByTokenHash(hashKey(token));
	if (!session) {
		return null;
	}
	return loadAllowedSession(session.userId, session.projectId);
}

async function loadAllowedSession(userId: string, projectId: string): Promise<McpAppSession | null> {
	const [user, role, mcpSettings] = await Promise.all([
		getUser({ id: userId }),
		getUserRoleInProject(projectId, userId),
		getMcpEndpointSettings(projectId),
	]);
	if (!user || user.deactivatedAt || !role || !mcpSettings.enabled) {
		return null;
	}
	return { user, projectId };
}

function readMcpAppToken(authorization: string | null): string | null {
	const token = authorization?.startsWith('Bearer ') ? authorization.slice('Bearer '.length).trim() : null;
	return token?.startsWith(TOKEN_PREFIX) ? token : null;
}

function generateSecret(): string {
	return crypto.randomBytes(SECRET_BYTES).toString('base64url');
}
