import { createRemoteJWKSet, decodeJwt, type JWTPayload, jwtVerify } from 'jose';

import { env } from '../env';
import { logger } from '../utils/logger';

const serviceAuth = env.MCP_SERVICE_AUTH;
const keySet = serviceAuth && createRemoteJWKSet(new URL(serviceAuth.jwksUrl));

export interface McpServiceIdentity {
	userId: string;
	projectId: string;
}

/** An unrecognized issuer falls through to normal MCP OAuth. A rejected service token does not. */
export async function resolveMcpServiceIdentity(token: string): Promise<McpServiceIdentity | null | undefined> {
	if (!serviceAuth || !keySet) {
		return undefined;
	}

	let claims: JWTPayload;
	try {
		claims = decodeJwt(token);
	} catch {
		return undefined;
	}
	if (claims.iss !== serviceAuth.issuer) {
		return undefined;
	}

	const { sub } = claims;
	if (!sub || !Object.hasOwn(serviceAuth.subjects, sub)) {
		return null;
	}

	try {
		await jwtVerify(token, keySet, {
			issuer: serviceAuth.issuer,
			audience: serviceAuth.audience,
			subject: sub,
			requiredClaims: ['exp'],
			algorithms: ['ES256', 'RS256', 'EdDSA'],
		});
	} catch {
		logger.warn('MCP service token rejected', { source: 'http' });
		return null;
	}

	const identity = serviceAuth.subjects[sub];
	logger.info('MCP service token verified', {
		source: 'http',
		context: { issuer: serviceAuth.issuer, subject: sub, ...identity },
	});
	return identity;
}
