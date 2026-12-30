import {
	auth,
	discoverOAuthProtectedResourceMetadata,
	discoverOAuthServerInfo,
	type OAuthClientProvider,
	refreshAuthorization,
} from '@modelcontextprotocol/sdk/client/auth.js';
import type {
	OAuthClientInformationMixed,
	OAuthClientMetadata,
	OAuthTokens,
} from '@modelcontextprotocol/sdk/shared/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import type { McpOAuthClientConfig } from '@nao/shared';

import type { DBMcpOAuthClient } from '../db/abstractSchema';
import { env, isCloud } from '../env';
import {
	deleteMcpUserToken,
	expireMcpUserToken,
	getMcpOAuthClient,
	getMcpUserToken,
	renewMcpUserTokens,
	saveMcpCodeVerifier,
	saveMcpUserTokens,
	upsertMcpOAuthClient,
} from '../queries/mcp-oauth.queries';
import { logger } from '../utils/logger';
import { fetchPublicUrl } from '../utils/safe-fetch';
import { openCredential, sealCredential } from '../utils/secret-vault';

const BASE_URL = env.BETTER_AUTH_URL.replace(/\/+$/, '');
/** Redirect URI to whitelist on a provider app when using a pre-registered OAuth client. */
export const MCP_OAUTH_CALLBACK_URL = `${BASE_URL}/api/mcp-oauth/callback`;
const TOKEN_EXPIRY_BUFFER_MS = 60_000;

/** On cloud, MCP and OAuth requests may only reach public addresses, never the metadata server or localhost. */
export const mcpFetch: FetchLike = (url, init) => (isCloud ? fetchPublicUrl(url, init) : fetch(url, init));

/** Thrown when a per-user MCP OAuth token is missing/invalid and the user must (re)connect. */
export class McpAuthRequiredError extends Error {
	constructor(public readonly server: string) {
		super(`MCP server "${server}" requires the user to connect their account.`);
		this.name = 'McpAuthRequiredError';
	}
}

interface ProviderOptions {
	projectId: string;
	userId: string;
	server: string;
	signedState: string;
	staticClient?: McpOAuthClientConfig;
}

/** Returns true if the MCP server advertises OAuth protected-resource metadata (RFC 9728). */
export async function isOAuthServer(serverUrl: string): Promise<boolean> {
	try {
		const metadata = await discoverOAuthProtectedResourceMetadata(serverUrl, undefined, mcpFetch);
		return !!metadata;
	} catch {
		return false;
	}
}

/** Heuristic for whether an MCP connection error is an OAuth/authorization failure. */
export function isUnauthorizedError(error: unknown): boolean {
	const message = (error instanceof Error ? error.message : String(error)).toLowerCase();
	return (
		message.includes('401') ||
		message.includes('unauthorized') ||
		message.includes('invalid_token') ||
		message.includes('www-authenticate')
	);
}

/**
 * Returns a valid access token for the user/server, refreshing it if expired.
 * Returns null when the user has no usable token and must (re)authorize.
 */
export async function getValidAccessToken(opts: {
	userId: string;
	projectId: string;
	server: string;
	serverUrl: string;
	staticClient?: McpOAuthClientConfig;
}): Promise<string | null> {
	const row = await getMcpUserToken(opts.userId, opts.projectId, opts.server);
	if (!row?.accessToken) {
		return null;
	}

	const accessToken = await openCredential({ userId: opts.userId }, row.accessToken);
	const stillValid = !row.expiresAt || row.expiresAt.getTime() - Date.now() > TOKEN_EXPIRY_BUFFER_MS;
	if (stillValid) {
		return accessToken;
	}
	if (!row.refreshToken) {
		return null;
	}

	try {
		const info = await discoverOAuthServerInfo(opts.serverUrl, { fetchFn: mcpFetch });
		const clientInformation = await resolveClientInformation(opts.projectId, opts.server, opts.staticClient);
		if (!clientInformation) {
			return null;
		}
		const refreshToken = await openCredential({ userId: opts.userId }, row.refreshToken);
		const tokens = await refreshAuthorization(info.authorizationServerUrl, {
			metadata: info.authorizationServerMetadata,
			clientInformation,
			refreshToken,
			fetchFn: mcpFetch,
		});
		const isRenewed = await saveRenewedTokens(opts, refreshToken, await toStoredTokens(opts.userId, tokens));
		return isRenewed ? tokens.access_token : await readStoredAccessToken(opts);
	} catch (error) {
		logger.error(`MCP OAuth refresh failed: ${opts.server}`, {
			source: 'tool',
			projectId: opts.projectId,
			context: { server: opts.server, error: String(error) },
		});
		await expireMcpUserToken(opts.userId, opts.projectId, opts.server);
		return null;
	}
}

/** Starts the authorization-code flow, returning the provider authorization URL to redirect to. */
export async function buildAuthorizationRedirect(opts: {
	projectId: string;
	userId: string;
	server: string;
	serverUrl: string;
	signedState: string;
	staticClient?: McpOAuthClientConfig;
}): Promise<{ status: 'redirect'; url: string } | { status: 'authorized' }> {
	const provider = new DbOAuthClientProvider(opts);
	const result = await auth(provider, { serverUrl: opts.serverUrl, fetchFn: mcpFetch });
	if (result === 'AUTHORIZED') {
		return { status: 'authorized' };
	}
	if (provider.authorizationUrl) {
		return { status: 'redirect', url: provider.authorizationUrl.toString() };
	}
	throw new Error('Failed to build MCP authorization URL');
}

/** Completes the authorization-code flow by exchanging the code for tokens. */
export async function completeAuthorization(opts: {
	projectId: string;
	userId: string;
	server: string;
	serverUrl: string;
	signedState: string;
	code: string;
	staticClient?: McpOAuthClientConfig;
}): Promise<void> {
	const provider = new DbOAuthClientProvider(opts);
	const result = await auth(provider, { serverUrl: opts.serverUrl, authorizationCode: opts.code, fetchFn: mcpFetch });
	if (result !== 'AUTHORIZED') {
		throw new Error('MCP authorization did not complete');
	}
}

/**
 * Returns false when the user disconnected or signed in again during the refresh. The background job may
 * encrypt the same refresh token again in between: it is still the used one, so the save is tried again.
 */
async function saveRenewedTokens(
	opts: { userId: string; projectId: string; server: string },
	usedRefreshToken: string,
	renewed: Awaited<ReturnType<typeof toStoredTokens>>,
): Promise<boolean> {
	const row = await getMcpUserToken(opts.userId, opts.projectId, opts.server);
	if (!row?.refreshToken || (await openCredential({ userId: opts.userId }, row.refreshToken)) !== usedRefreshToken) {
		return false;
	}
	return (
		(await renewMcpUserTokens(opts.userId, opts.projectId, opts.server, row.refreshToken, renewed)) ||
		saveRenewedTokens(opts, usedRefreshToken, renewed)
	);
}

async function readStoredAccessToken(opts: {
	userId: string;
	projectId: string;
	server: string;
}): Promise<string | null> {
	const row = await getMcpUserToken(opts.userId, opts.projectId, opts.server);
	return row?.accessToken ? openCredential({ userId: opts.userId }, row.accessToken) : null;
}

async function toStoredTokens(userId: string, tokens: OAuthTokens) {
	return {
		accessToken: await sealCredential({ userId }, tokens.access_token),
		refreshToken: tokens.refresh_token ? await sealCredential({ userId }, tokens.refresh_token) : null,
		expiresAt: tokens.expires_in !== undefined ? new Date(Date.now() + tokens.expires_in * 1000) : null,
		scope: tokens.scope ?? null,
	};
}

/**
 * A static client configured in `mcp.json` always wins over a dynamically registered one, so
 * switching a server from DCR to a pre-registered client never reuses the stale registration.
 */
async function resolveClientInformation(
	projectId: string,
	server: string,
	staticClient?: McpOAuthClientConfig,
): Promise<OAuthClientInformationMixed | undefined> {
	if (staticClient) {
		await ensureStaticClientRecord(projectId, server, staticClient);
		return clientInformationFromConfig(staticClient);
	}
	const row = await getMcpOAuthClient(projectId, server);
	return row && isDynamicallyRegistered(row) ? clientInformationFromRow(row) : undefined;
}

function isDynamicallyRegistered(row: DBMcpOAuthClient): boolean {
	return !!row.clientData;
}

async function ensureStaticClientRecord(
	projectId: string,
	server: string,
	staticClient: McpOAuthClientConfig,
): Promise<void> {
	const row = await getMcpOAuthClient(projectId, server);
	if (row?.clientId === staticClient.clientId && !row.clientSecret && !row.clientData) {
		return;
	}
	await upsertMcpOAuthClient(projectId, server, {
		clientId: staticClient.clientId,
		clientSecret: null,
		clientData: null,
	});
}

function clientInformationFromConfig(staticClient: McpOAuthClientConfig): OAuthClientInformationMixed {
	return { client_id: staticClient.clientId, client_secret: staticClient.clientSecret };
}

async function clientInformationFromRow(row: DBMcpOAuthClient): Promise<OAuthClientInformationMixed> {
	const owner = { projectId: row.projectId };
	if (row.clientData) {
		try {
			return JSON.parse(await openCredential(owner, row.clientData)) as OAuthClientInformationMixed;
		} catch {
			// Fall back to the discrete columns below
		}
	}
	return {
		client_id: row.clientId,
		client_secret: row.clientSecret ? await openCredential(owner, row.clientSecret) : undefined,
	};
}

/**
 * OAuth client provider backed by nao's database. A provider instance is scoped to a single
 * (user, project, server) "session"; tokens never cross users.
 */
class DbOAuthClientProvider implements OAuthClientProvider {
	authorizationUrl?: URL;

	constructor(private readonly opts: ProviderOptions) {}

	get redirectUrl(): string {
		return MCP_OAUTH_CALLBACK_URL;
	}

	get clientMetadata(): OAuthClientMetadata {
		return {
			client_name: 'nao',
			redirect_uris: [MCP_OAUTH_CALLBACK_URL],
			grant_types: ['authorization_code', 'refresh_token'],
			response_types: ['code'],
			token_endpoint_auth_method: 'none',
		};
	}

	state(): string {
		return this.opts.signedState;
	}

	async clientInformation(): Promise<OAuthClientInformationMixed | undefined> {
		return resolveClientInformation(this.opts.projectId, this.opts.server, this.opts.staticClient);
	}

	async saveClientInformation(info: OAuthClientInformationMixed): Promise<void> {
		const owner = { projectId: this.opts.projectId };
		await upsertMcpOAuthClient(this.opts.projectId, this.opts.server, {
			clientId: info.client_id,
			clientSecret: info.client_secret ? await sealCredential(owner, info.client_secret) : null,
			clientData: await sealCredential(owner, JSON.stringify(info)),
		});
	}

	async tokens(): Promise<OAuthTokens | undefined> {
		const row = await getMcpUserToken(this.opts.userId, this.opts.projectId, this.opts.server);
		if (!row?.accessToken) {
			return undefined;
		}
		const owner = { userId: this.opts.userId };
		return {
			access_token: await openCredential(owner, row.accessToken),
			token_type: 'Bearer',
			refresh_token: row.refreshToken ? await openCredential(owner, row.refreshToken) : undefined,
			scope: row.scope ?? undefined,
			expires_in: row.expiresAt
				? Math.max(0, Math.floor((row.expiresAt.getTime() - Date.now()) / 1000))
				: undefined,
		};
	}

	async saveTokens(tokens: OAuthTokens): Promise<void> {
		await saveMcpUserTokens(
			this.opts.userId,
			this.opts.projectId,
			this.opts.server,
			await toStoredTokens(this.opts.userId, tokens),
		);
	}

	redirectToAuthorization(authorizationUrl: URL): void {
		this.authorizationUrl = authorizationUrl;
	}

	async saveCodeVerifier(codeVerifier: string): Promise<void> {
		const { userId, projectId, server } = this.opts;
		await saveMcpCodeVerifier(userId, projectId, server, await sealCredential({ userId }, codeVerifier));
	}

	async codeVerifier(): Promise<string> {
		const row = await getMcpUserToken(this.opts.userId, this.opts.projectId, this.opts.server);
		if (!row?.codeVerifier) {
			throw new Error('Missing PKCE code verifier for MCP authorization');
		}
		return openCredential({ userId: this.opts.userId }, row.codeVerifier);
	}

	async invalidateCredentials(scope: 'all' | 'client' | 'tokens' | 'verifier' | 'discovery'): Promise<void> {
		if (scope === 'tokens' || scope === 'all') {
			await deleteMcpUserToken(this.opts.userId, this.opts.projectId, this.opts.server);
		}
	}
}
