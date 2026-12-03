import { createHash } from 'node:crypto';

import { and, eq, gt } from 'drizzle-orm';

import { getSession, verifyOAuthAccessToken } from '../auth';
import s from '../db/abstractSchema';
import { db } from '../db/db';
import { MCP_TOKEN_AUDIENCES } from '../env';
import { isUserDeactivated } from '../queries/user.queries';
import { logger, serializeError } from '../utils/logger';
import { convertHeaders } from '../utils/utils';
import { resolveMcpServiceIdentity } from './service-auth';

export interface McpIdentity {
	userId: string;
	projectId?: string;
}

export async function resolveMcpIdentity(fastifyRequest: {
	headers: Record<string, string | string[] | undefined>;
	url: string;
}): Promise<McpIdentity | null> {
	const headers = convertHeaders(fastifyRequest.headers);

	const session = await getSession(headers);
	if (session?.twoFactorSetupRequired) {
		return null;
	}
	const identity = session ? { userId: session.user.id } : await verifyBearerToken(headers.get('authorization'));
	if (!identity || (await isUserDeactivated(identity.userId))) {
		return null;
	}
	return identity;
}

async function verifyBearerToken(authorization: string | null): Promise<McpIdentity | null> {
	if (!authorization?.startsWith('Bearer ')) {
		return null;
	}
	const token = authorization.slice('Bearer '.length).trim();
	if (!token) {
		return null;
	}

	const serviceIdentity = await resolveMcpServiceIdentity(token);
	if (serviceIdentity !== undefined) {
		return serviceIdentity;
	}
	const userId = (await verifyAsJwt(token)) ?? (await verifyAsOpaqueToken(token));
	if (!userId) {
		logger.warn('MCP bearer token rejected', { source: 'http' });
		return null;
	}
	return { userId };
}

async function verifyAsJwt(token: string): Promise<string | null> {
	try {
		const payload = await verifyOAuthAccessToken(token, MCP_TOKEN_AUDIENCES);
		return typeof payload.sub === 'string' ? payload.sub : null;
	} catch (error) {
		const message = error instanceof Error ? `${error.name}: ${error.message}` : String(error);
		logger.warn(`MCP JWT verification failed (audience=${MCP_TOKEN_AUDIENCES.join(',')}): ${message}`, {
			source: 'http',
			context: { error: serializeError(error) },
		});
		return null;
	}
}

async function verifyAsOpaqueToken(token: string): Promise<string | null> {
	const hashed = sha256Base64Url(token);
	const [row] = await db
		.select({ userId: s.oauthAccessToken.userId })
		.from(s.oauthAccessToken)
		.where(and(eq(s.oauthAccessToken.token, hashed), gt(s.oauthAccessToken.expiresAt, new Date())))
		.limit(1)
		.execute();

	return row?.userId ?? null;
}

function sha256Base64Url(value: string): string {
	return createHash('sha256').update(value).digest('base64url');
}
