/* @license Enterprise */

import { readEntraTenantId } from '@nao/shared/entra';
import { refreshAccessToken } from 'better-auth/oauth2';
import { and, eq } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { env, isCloud } from '../env';
import { getSsoProviderByProjectId } from '../queries/sso-provider.queries';
import type { StoredSecret } from '../types/stored-secret';
import { logger, serializeError } from '../utils/logger';
import { memoizeUntilRejected } from '../utils/memoize-until-rejected';
import { assertSafeHost } from '../utils/safe-fetch';
import { openSecret, sealSecret } from '../utils/secret-vault';
import { getOidcProviderId, isOidcConfigured } from './oidc-auth.service';
import { readOidcConfig } from './organization-sso.service';

/** Refreshed this early so the token outlives the warehouse queries of a long agent run. */
export const MIN_ACCESS_TOKEN_VALIDITY_MS = 5 * 60 * 1000;
/** How long a rejected refresh waits for another replica to save the token it rotated. */
const ROTATION_WAIT_ATTEMPTS = 6;
const ROTATION_WAIT_DELAY_MS = 500;

interface OidcClient {
	providerId: string;
	clientId: string;
	clientSecret: string;
	authentication: 'basic' | 'post';
	getTokenEndpoint: () => Promise<string>;
	/** Microsoft Entra ID refresh tokens serve any resource, so each refresh names the scopes of the token it wants. */
	refreshScope?: string;
}

interface OidcAccount {
	id: string;
	userId: string;
	accessToken: string | null;
	accessTokenExpiresAt: Date | null;
	refreshToken: string | null;
	/** As the database holds it: each encryption of a token differs, so only this form can be compared in a query. */
	storedRefreshToken: StoredSecret | null;
}

const ACCOUNT_TOKEN_COLUMNS = {
	id: s.account.id,
	userId: s.account.userId,
	accessToken: s.account.accessToken,
	accessTokenExpiresAt: s.account.accessTokenExpiresAt,
	refreshToken: s.account.refreshToken,
};

const pendingRefreshes = new Map<string, Promise<string | null>>();

const tokenEndpoint = memoizeUntilRejected(fetchTokenEndpoint);

/**
 * Returns an access token from the user's OIDC sign-in, refreshing it with the stored refresh token
 * when it is about to expire. Providers such as Okta rotate refresh tokens, so the new one is saved.
 */
export async function getOidcAccessTokenForUser(userId: string, projectId: string): Promise<string | null> {
	const client = await resolveOidcClient(projectId);
	if (!client) {
		return null;
	}
	const account = await findOidcAccount(userId, client.providerId);
	if (!account) {
		return null;
	}
	if (account.accessToken && isValidLongEnough(account.accessTokenExpiresAt)) {
		return account.accessToken;
	}
	if (!account.refreshToken) {
		return null;
	}
	return refreshOnce(account.id, account.refreshToken, client);
}

/** The instance-wide OIDC sign-in when it is configured, otherwise the SSO the project's organization connected on nao Cloud. */
async function resolveOidcClient(projectId: string): Promise<OidcClient | null> {
	if (isOidcConfigured()) {
		return {
			providerId: getOidcProviderId(),
			clientId: env.OIDC_CLIENT_ID!,
			clientSecret: env.OIDC_CLIENT_SECRET!,
			authentication: 'post',
			getTokenEndpoint: () => tokenEndpoint.get(),
		};
	}
	if (!isCloud) {
		return null;
	}
	return resolveOrganizationSsoClient(projectId);
}

async function resolveOrganizationSsoClient(projectId: string): Promise<OidcClient | null> {
	const provider = await getSsoProviderByProjectId(projectId);
	const config = readOidcConfig(provider);
	if (!provider || !config?.tokenEndpoint || !config.clientSecret) {
		return null;
	}
	const ssoTokenEndpoint = config.tokenEndpoint;
	return {
		providerId: provider.providerId,
		clientId: config.clientId,
		clientSecret: config.clientSecret,
		authentication: config.tokenEndpointAuthentication === 'client_secret_basic' ? 'basic' : 'post',
		getTokenEndpoint: async () => {
			await assertSafeHost(new URL(ssoTokenEndpoint).hostname);
			return ssoTokenEndpoint;
		},
		refreshScope: readEntraTenantId(provider.issuer) ? config.scopes?.join(' ') : undefined,
	};
}

async function findOidcAccount(userId: string, providerId: string): Promise<OidcAccount | undefined> {
	const [account] = await db
		.select(ACCOUNT_TOKEN_COLUMNS)
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, providerId)))
		.limit(1);
	return account && openAccount(account);
}

async function findAccountById(accountId: string): Promise<OidcAccount | undefined> {
	const [account] = await db.select(ACCOUNT_TOKEN_COLUMNS).from(s.account).where(eq(s.account.id, accountId));
	return account && openAccount(account);
}

async function openAccount(
	stored: Omit<OidcAccount, 'accessToken' | 'refreshToken' | 'storedRefreshToken'> & {
		accessToken: StoredSecret | null;
		refreshToken: StoredSecret | null;
	},
): Promise<OidcAccount> {
	const owner = { userId: stored.userId };
	return {
		...stored,
		accessToken: stored.accessToken && (await openSecret(owner, stored.accessToken)),
		refreshToken: stored.refreshToken && (await openSecret(owner, stored.refreshToken)),
		storedRefreshToken: stored.refreshToken,
	};
}

function isValidLongEnough(expiresAt: Date | null): boolean {
	return !expiresAt || expiresAt.getTime() - Date.now() > MIN_ACCESS_TOKEN_VALIDITY_MS;
}

/** Concurrent runs of this replica share one refresh: a rotated refresh token can only be redeemed once. */
function refreshOnce(accountId: string, refreshToken: string, client: OidcClient): Promise<string | null> {
	const pending = pendingRefreshes.get(accountId);
	if (pending) {
		return pending;
	}
	const refresh = refreshAndStore(accountId, refreshToken, client).finally(() => {
		pendingRefreshes.delete(accountId);
	});
	pendingRefreshes.set(accountId, refresh);
	return refresh;
}

async function refreshAndStore(accountId: string, refreshToken: string, client: OidcClient): Promise<string | null> {
	try {
		const tokens = await refreshAccessToken({
			refreshToken,
			options: { clientId: client.clientId, clientSecret: client.clientSecret },
			tokenEndpoint: await client.getTokenEndpoint(),
			authentication: client.authentication,
			extraParams: client.refreshScope ? { scope: client.refreshScope } : undefined,
		});
		if (!tokens.accessToken) {
			return null;
		}
		await replaceTokens(accountId, refreshToken, {
			accessToken: tokens.accessToken,
			accessTokenExpiresAt: tokens.accessTokenExpiresAt ?? null,
			refreshToken: tokens.refreshToken ?? refreshToken,
		});
		return tokens.accessToken;
	} catch (error) {
		const rotatedElsewhere = await waitForTokenRotatedElsewhere(accountId, refreshToken);
		if (rotatedElsewhere) {
			return rotatedElsewhere;
		}
		logger.warn('Could not refresh the OIDC access token', {
			source: 'system',
			context: { error: serializeError(error) },
		});
		return null;
	}
}

/**
 * Saves nothing when the refresh token that was redeemed is no longer the stored one. The background job may
 * encrypt that same token again in between: it is still the redeemed one, so the save is tried again.
 */
async function replaceTokens(
	accountId: string,
	redeemedRefreshToken: string,
	tokens: { accessToken: string; accessTokenExpiresAt: Date | null; refreshToken: string },
): Promise<void> {
	const account = await findAccountById(accountId);
	if (!account?.storedRefreshToken || account.refreshToken !== redeemedRefreshToken) {
		return;
	}
	const owner = { userId: account.userId };
	const saved = await db
		.update(s.account)
		.set({
			accessToken: await sealSecret(owner, tokens.accessToken),
			accessTokenExpiresAt: tokens.accessTokenExpiresAt,
			refreshToken: await sealSecret(owner, tokens.refreshToken),
		})
		.where(and(eq(s.account.id, accountId), eq(s.account.refreshToken, account.storedRefreshToken)))
		.returning({ id: s.account.id })
		.execute();
	if (saved.length === 0) {
		await replaceTokens(accountId, redeemedRefreshToken, tokens);
	}
}

/**
 * Another replica may have redeemed the same rotating refresh token first, making the provider reject ours.
 * The token it saves is then valid for this run too.
 */
async function waitForTokenRotatedElsewhere(accountId: string, usedRefreshToken: string): Promise<string | null> {
	for (let attempt = 0; attempt < ROTATION_WAIT_ATTEMPTS; attempt++) {
		const account = await findAccountById(accountId);
		if (!account) {
			return null;
		}
		if (
			account.refreshToken !== usedRefreshToken &&
			account.accessToken &&
			isValidLongEnough(account.accessTokenExpiresAt)
		) {
			return account.accessToken;
		}
		await new Promise((resolve) => {
			setTimeout(resolve, ROTATION_WAIT_DELAY_MS);
		});
	}
	return null;
}

async function fetchTokenEndpoint(): Promise<string> {
	const response = await fetch(env.OIDC_DISCOVERY_URL!);
	if (!response.ok) {
		throw new Error(`OIDC discovery failed with status ${response.status}`);
	}
	const discovery = (await response.json()) as { token_endpoint?: string };
	if (!discovery.token_endpoint) {
		throw new Error('OIDC discovery document has no token_endpoint');
	}
	return discovery.token_endpoint;
}
