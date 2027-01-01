import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { SSEClientTransport } from '@modelcontextprotocol/sdk/client/sse.js';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import type {
	McpAccess,
	McpOAuthClientConfig,
	McpServerConfig,
	McpServerStatus,
	McpToolSummary,
	McpTransport,
} from '@nao/shared';
import { ALL_MCP_ACCESS, debounce, isMcpServerGranted, isMcpToolGranted, mcpJsonSchema } from '@nao/shared';
import type { ErrorObject, ValidateFunction } from 'ajv';
import Ajv2020 from 'ajv/dist/2020';
import { createHash } from 'crypto';
import { Effect } from 'effect';
import { existsSync, watch } from 'fs';
import { mkdir, readdir, readFile, unlink, writeFile } from 'fs/promises';
import { createRuntime, type Runtime, ServerDefinition } from 'mcporter';
import { isAbsolute, join, relative, resolve, sep } from 'path';

import { isCloud } from '../env';
import {
	claimMcpDiscoveryUser,
	expireMcpUserToken,
	getMcpOAuthClient,
	getMcpUserConnection,
} from '../queries/mcp-oauth.queries';
import {
	getDisabledMcpServers,
	getDisabledMcpTools,
	getEnvVars,
	retrieveProjectById,
} from '../queries/project.queries';
import { repeatInBackground } from '../utils/effect-runtime';
import { logger } from '../utils/logger';
import { replaceEnvVars } from '../utils/utils';
import { getValidAccessToken, isOAuthServer, isUnauthorizedError, McpAuthRequiredError, mcpFetch } from './mcp-oauth';
import {
	buildMcpOpenApiDocument,
	extractToolsFromOpenApi,
	type McpToolDefinition,
	type OpenApiToolInfo,
} from './mcp-openapi';

const HTTP_TRANSPORTS = ['streamable-http', 'sse', 'http'];
const MCPS_DIR = ['agent', 'mcps'];
const GITIGNORE_CONTENT = '# nao: discovered MCP tool specs (generated at runtime)\n*/\n';
const RUNTIME_ENV_PLACEHOLDER = /\$\{([A-Za-z_][A-Za-z0-9_]*)\}/g;
const RUNTIME_ENV_DIRECT_PREFIX = '$env:';
const MAX_CACHED_PROJECTS = 32;
const HTTP_POOL_IDLE_TTL_MS = 2 * 60 * 1000;
const HTTP_POOL_MAX_AGE_MS = 10 * 60 * 1000;
const HTTP_POOL_MAX_IDLE_PER_KEY = 4;
const HTTP_POOL_MAX_KEYS_PER_PROJECT = 32;

type DisabledSets = { servers: Set<string>; tools: Set<string> };

/** A runtime paired with the servers registered on it, so the two can never describe different instances. */
type RuntimeSession = { runtime: Runtime; registered: Set<string> };

type PreferredHttpTransport = 'streamable-http' | 'sse';

interface HttpClientCallOptions {
	/** A server can keep state per session, so a pooled session is never shared between users. */
	userId?: string;
	signal?: AbortSignal;
	retryAnyNonAuthError?: boolean;
	/** The call may change remote state, so it is only sent again when the first attempt never reached the server. */
	hasSideEffects?: boolean;
}

interface PooledHttpClient {
	client: Client;
	createdAt: number;
	lastUsedAt: number;
	poolGeneration: number;
}

interface ProjectMcpState {
	projectId: string | null;
	projectPath: string;
	mcpJsonFilePath: string;
	mcpServers: Record<string, McpServerConfig>;
	runtimePromise: Promise<RuntimeSession> | null;
	discovered: Record<string, McpToolDefinition[]>;
	oauth: Record<string, boolean>;
	validators: Map<string, ValidateFunction>;
	failedConnections: Record<string, string>;
	configError: string | null;
	fileWatcher: ReturnType<typeof watch> | null;
	debouncedReload: () => void;
	initPromise: Promise<void> | null;
	preferredTransport: Map<string, PreferredHttpTransport>;
	httpPool: Map<string, PooledHttpClient[]>;
	/** Bumped whenever the pool is cleared, so a client checked out before that is closed instead of returned. */
	httpPoolGeneration: number;
}

/** Thrown when `mcp_call` arguments do not match the target tool's discovered input schema. */
export class McpArgsValidationError extends Error {
	constructor(
		public readonly server: string,
		public readonly tool: string,
		public readonly issues: string[],
	) {
		super(`Invalid arguments for MCP tool "${tool}" on server "${server}": ${issues.join('; ')}`);
		this.name = 'McpArgsValidationError';
	}
}

/** Thrown when a server's `oauth` block references environment variables that are not set. */
export class McpOAuthConfigError extends Error {
	constructor(
		public readonly server: string,
		public readonly missingVariables: string[],
	) {
		super(
			`MCP server "${server}" needs ${missingVariables.join(', ')} to be set. ` +
				'Add it in Settings > Environment variables or in the server environment.',
		);
		this.name = 'McpOAuthConfigError';
	}
}

/**
 * Thrown when a server is declared with a transport this deployment refuses to run. In cloud
 * mode only HTTP transports are allowed: a stdio server would spawn an arbitrary command on
 * the shared host, so it is never registered on the runtime.
 */
export class McpTransportNotAllowedError extends Error {
	constructor(public readonly server: string) {
		super(
			`MCP server "${server}" uses a command-based (stdio) transport, which is not available in cloud mode. ` +
				'Use an HTTP transport (streamable-http or sse) instead.',
		);
		this.name = 'McpTransportNotAllowedError';
	}
}

/**
 * Thrown in cloud mode when a header still references a variable once the project's own variables
 * are applied. The MCP runtime would resolve it against the environment of the nao process, which
 * holds nao's secrets and not the project's.
 */
export class McpHeaderVariableError extends Error {
	constructor(
		public readonly server: string,
		public readonly variables: string[],
	) {
		super(
			`MCP server "${server}" has a header referencing ${variables.join(', ')}, which this project does not define. ` +
				'Add it in Settings > Environment variables and reference it as ${NAME}.',
		);
		this.name = 'McpHeaderVariableError';
	}
}

/** Turns an Ajv validation error into a short, model-readable sentence. */
function formatSchemaError(error: ErrorObject): string {
	const path = error.instancePath ? error.instancePath.replace(/^\//, '').replaceAll('/', '.') : '';
	const where = path ? `\`${path}\`` : 'arguments';
	const extra =
		error.keyword === 'additionalProperties' && 'additionalProperty' in error.params
			? ` (\`${error.params.additionalProperty}\`)`
			: '';
	return `${where} ${error.message ?? 'is invalid'}${extra}`;
}

/** Errors a project admin fixes in `mcp.json`, as opposed to a server that failed to answer. */
function isServerConfigError(error: unknown): error is Error {
	return (
		error instanceof McpTransportNotAllowedError ||
		error instanceof McpOAuthConfigError ||
		error instanceof McpHeaderVariableError
	);
}

function isWithinDirectory(base: string, target: string): boolean {
	const relativePath = relative(base, target);
	return (
		relativePath === '' ||
		(!!relativePath && relativePath !== '..' && !relativePath.startsWith(`..${sep}`) && !isAbsolute(relativePath))
	);
}

/** Names the MCP runtime would read from the process environment to fill in a header value. */
function runtimeEnvReferences(headerValue: string): string[] {
	if (headerValue.startsWith(RUNTIME_ENV_DIRECT_PREFIX)) {
		return [headerValue.slice(RUNTIME_ENV_DIRECT_PREFIX.length)];
	}
	return [...headerValue.matchAll(RUNTIME_ENV_PLACEHOLDER)].map((match) => match[1]);
}

/** The servers declared in `mcp.json`, with their variables resolved. Throws when the file is invalid. */
export function parseMcpServers(fileContent: string, envVars: Record<string, string>): Record<string, McpServerConfig> {
	return mcpJsonSchema.parse(resolveConfigEnvVars(JSON.parse(fileContent), envVars)).mcpServers;
}

function resolveConfigEnvVars(value: unknown, envVars: Record<string, string>): unknown {
	if (typeof value === 'string') {
		return replaceEnvVars(value, envVars);
	}
	if (Array.isArray(value)) {
		return value.map((item) => resolveConfigEnvVars(item, envVars));
	}
	if (value && typeof value === 'object') {
		return Object.fromEntries(
			Object.entries(value).map(([key, item]) => [
				replaceEnvVars(key, envVars),
				resolveConfigEnvVars(item, envVars),
			]),
		);
	}
	return value;
}

function buildHttpPoolKey(
	server: string,
	url: string,
	transport: string | undefined,
	headers: Record<string, string>,
	userId: string | undefined,
): string {
	const sortedHeaders = Object.entries(headers).sort(([a], [b]) => a.localeCompare(b));
	return createHash('sha256')
		.update(
			JSON.stringify({ server, url, transport: transport ?? '', headers: sortedHeaders, userId: userId ?? '' }),
		)
		.digest('hex');
}

function isReconnectableTransportError(error: unknown): boolean {
	if (isUnauthorizedError(error) || !(error instanceof Error)) {
		return false;
	}
	const code = transportErrorCode(error);
	if (
		code === 'ECONNRESET' ||
		code === 'ECONNREFUSED' ||
		code === 'EPIPE' ||
		code === 'UND_ERR_SOCKET' ||
		code === 'UND_ERR_CLOSED'
	) {
		return true;
	}
	return /not connected|connection closed|transport.*closed|socket hang up|fetch failed|broken pipe|session.*(expired|not found|invalid)/i.test(
		error.message,
	);
}

function isPooledClientFresh(entry: PooledHttpClient, now: number): boolean {
	return now - entry.lastUsedAt <= HTTP_POOL_IDLE_TTL_MS && now - entry.createdAt <= HTTP_POOL_MAX_AGE_MS;
}

function canRetryOnFreshClient(error: unknown, options: HttpClientCallOptions): boolean {
	if (options.hasSideEffects) {
		return isUnsentRequestError(error);
	}
	return options.retryAnyNonAuthError === true || isReconnectableTransportError(error);
}

/** Failures that prove the server never ran the request, so even a call with side effects can be sent again. */
function isUnsentRequestError(error: unknown): boolean {
	if (isUnauthorizedError(error) || !(error instanceof Error)) {
		return false;
	}
	const code = transportErrorCode(error);
	return (
		code === 'ECONNREFUSED' ||
		code === 'UND_ERR_CLOSED' ||
		/not connected|session.*(expired|not found|invalid)/i.test(error.message)
	);
}

function transportErrorCode(error: Error): string | undefined {
	return (
		(error as { code?: string; cause?: { code?: string } }).code ??
		(error as { cause?: { code?: string } }).cause?.code
	);
}

/**
 * Manages MCP servers declared in `agent/mcps/mcp.json`. Instead of loading every tool
 * into the agent context window, it discovers each server's tools and writes the enabled
 * ones as per-tool OpenAPI specs on disk (`agent/mcps/<server>/<tool>.json`). The agent
 * explores those specs with the file tools and invokes a tool on demand through the
 * `mcp_call` tool. OAuth-protected servers are scoped per user: discovery uses the admin's
 * token and each runtime call uses the calling user's token.
 */
export class McpService {
	private _projects = new Map<string, ProjectMcpState>();
	private _activeProjectId: string | null = null;
	private _defaultState: ProjectMcpState;
	private _ajv: Ajv2020 | null = null;
	private _stopHttpPoolSweep: (() => Promise<void>) | null = null;

	constructor() {
		this._defaultState = this._createProjectState(null);
	}

	private get _projectId(): string | null {
		return this._currentState().projectId;
	}

	private set _projectId(projectId: string | null) {
		if (projectId === null) {
			this._activeProjectId = null;
			this._defaultState.projectId = null;
			return;
		}
		const existing = this._projects.get(projectId);
		if (existing) {
			this._touchProject(projectId, existing);
			this._activeProjectId = projectId;
			return;
		}
		const base = this._activeProjectId === null ? this._defaultState : this._createProjectState(projectId);
		base.projectId = projectId;
		if (base === this._defaultState) {
			this._defaultState = this._createProjectState(null);
		}
		this._touchProject(projectId, base);
		this._activeProjectId = projectId;
	}

	private get _projectPath(): string {
		return this._currentState().projectPath;
	}

	private set _projectPath(value: string) {
		this._currentState().projectPath = value;
	}

	private get _mcpJsonFilePath(): string {
		return this._currentState().mcpJsonFilePath;
	}

	private set _mcpJsonFilePath(value: string) {
		this._currentState().mcpJsonFilePath = value;
	}

	private get _mcpServers(): Record<string, McpServerConfig> {
		return this._currentState().mcpServers;
	}

	private set _mcpServers(value: Record<string, McpServerConfig>) {
		this._currentState().mcpServers = value;
	}

	private get _runtimePromise(): Promise<RuntimeSession> | null {
		return this._currentState().runtimePromise;
	}

	private set _runtimePromise(value: Promise<RuntimeSession> | null) {
		this._currentState().runtimePromise = value;
	}

	private get _discovered(): Record<string, McpToolDefinition[]> {
		return this._currentState().discovered;
	}

	private set _discovered(value: Record<string, McpToolDefinition[]>) {
		this._currentState().discovered = value;
	}

	private get _oauth(): Record<string, boolean> {
		return this._currentState().oauth;
	}

	private set _oauth(value: Record<string, boolean>) {
		this._currentState().oauth = value;
	}

	private get _validators(): Map<string, ValidateFunction> {
		return this._currentState().validators;
	}

	private get _failedConnections(): Record<string, string> {
		return this._currentState().failedConnections;
	}

	private set _failedConnections(value: Record<string, string>) {
		this._currentState().failedConnections = value;
	}

	private get _configError(): string | null {
		return this._currentState().configError;
	}

	private set _configError(value: string | null) {
		this._currentState().configError = value;
	}

	private get _initPromise(): Promise<void> | null {
		return this._currentState().initPromise;
	}

	private set _initPromise(value: Promise<void> | null) {
		this._currentState().initPromise = value;
	}

	public async initializeMcpState(projectId: string, knownProjectPath?: string | null): Promise<void> {
		await this._initializedState(projectId, knownProjectPath);
	}

	/** The project's own state once initialized, held by the caller so an eviction never swaps in another project. */
	private async _initializedState(projectId: string, knownProjectPath?: string | null): Promise<ProjectMcpState> {
		let state = this._projects.get(projectId);
		if (state) {
			this._touchProject(projectId, state);
			this._activeProjectId = projectId;
			if (state.initPromise) {
				await state.initPromise;
				return state;
			}
		} else {
			state = this._createProjectState(projectId);
			this._touchProject(projectId, state);
			this._activeProjectId = projectId;
		}

		if (state.fileWatcher) {
			state.fileWatcher.close();
			state.fileWatcher = null;
		}

		const initPromise = this._initialize(projectId, state, knownProjectPath).catch((err) => {
			if (state.initPromise === initPromise) {
				state.initPromise = null;
			}
			throw err;
		});
		state.initPromise = initPromise;
		await initPromise;
		return state;
	}

	public async refreshProjectConfig(projectId: string): Promise<void> {
		const state = this._projects.get(projectId);
		if (!state?.initPromise) {
			return;
		}

		try {
			await state.initPromise;
			if (this._projects.get(projectId) !== state) {
				return;
			}

			this._resetRuntime(state);
			this._resetDiscovery(state);
			await this._loadConfig(state);
			await this._discoverAll(state);
		} catch (error) {
			logger.error(`MCP config refresh failed: ${String(error)}`, {
				source: 'tool',
				projectId,
			});
		}
	}

	/** Configured servers whose transport this deployment is allowed to run. */
	public getConfiguredServerNames(projectId?: string): string[] {
		const state = projectId ? this._projects.get(projectId) : this._currentState();
		return state ? this._configuredServerNames(state) : [];
	}

	/** Cloud only runs HTTP servers: a stdio server would spawn a command on the shared host. */
	public isTransportAllowed(config: McpServerConfig): boolean {
		return !isCloud || this._transportOf(config) === 'http';
	}

	public async getConfigError(projectId: string): Promise<string | null> {
		return (await this._initializedState(projectId)).configError;
	}

	/** Configured servers the agent is currently allowed to call (not disabled by admin, granted by the user's groups). */
	public async getEnabledServers(projectId: string, access: McpAccess = ALL_MCP_ACCESS): Promise<string[]> {
		return this._enabledServers(projectId, await this._initializedState(projectId), access);
	}

	/**
	 * The tools the agent may call on each enabled server, optionally restricted to `allowedServers`,
	 * from this session's discovery or the on-disk specs. Servers not discovered yet have no tools.
	 */
	public async getCallableTools(
		projectId: string,
		allowedServers: string[] | null,
		access: McpAccess = ALL_MCP_ACCESS,
	): Promise<{ server: string; tools: string[] }[]> {
		const state = await this._initializedState(projectId);
		const servers = (await this._enabledServers(projectId, state, access)).filter(
			(server) => !allowedServers || allowedServers.includes(server),
		);
		const disabled = await this._loadDisabled(state);
		return Promise.all(
			servers.map(async (server) => {
				const summaries = await this._serverToolSummaries(server, disabled, state);
				const tools = summaries
					.filter((tool) => tool.enabled && isMcpToolGranted(access, server, tool.name))
					.map((tool) => tool.name);
				return { server, tools };
			}),
		);
	}

	/** The configured URL for an HTTP server, or null if not an HTTP server. */
	public async getServerUrl(projectId: string, server: string): Promise<string | null> {
		const config = (await this._initializedState(projectId)).mcpServers[server];
		if (!config || this._transportOf(config) !== 'http' || !config.url) {
			return null;
		}
		return config.url.toString();
	}

	/** The pre-registered OAuth client declared for a server in `mcp.json`, if any. */
	public async getServerOAuthClient(projectId: string, server: string): Promise<McpOAuthClientConfig | undefined> {
		const config = (await this._initializedState(projectId)).mcpServers[server];
		return config ? this._staticOAuthClient(server, config) : undefined;
	}

	public async getServersStatus(
		projectId: string,
		userId?: string,
		access: McpAccess = ALL_MCP_ACCESS,
	): Promise<McpServerStatus[]> {
		const state = await this._initializedState(projectId);
		const disabled = await this._loadDisabled(state);
		const grantedServers = Object.entries(state.mcpServers).filter(([name]) => isMcpServerGranted(access, name));

		return Promise.all(
			grantedServers.map(async ([name, config]) => {
				if (!this.isTransportAllowed(config)) {
					return this._blockedServerStatus(name, config, disabled);
				}
				const tools = (await this._serverToolSummaries(name, disabled, state)).filter((tool) =>
					isMcpToolGranted(access, name, tool.name),
				);
				const discovered = state.discovered[name] !== undefined || existsSync(this._serverDir(name, state));
				const oauth = await this._ensureOAuthFlag(name, config, state);
				const connection = oauth && userId ? await getMcpUserConnection(userId, projectId, name) : null;
				return {
					name,
					transport: this._transportOf(config),
					url: this._serverOrigin(config),
					enabled: !disabled.servers.has(name),
					discovered,
					connectionOk: state.discovered[name] !== undefined && !state.failedConnections[name],
					oauth,
					oauthConnected: connection?.isConnected ?? false,
					oauthExpired: connection?.isExpired ?? false,
					connectedAt: connection?.connectedAt.toISOString(),
					toolCount: tools.length,
					enabledToolCount: tools.filter((tool) => tool.enabled).length,
					tools,
					specPath: this._virtualServerDir(name),
					error: this._oauthConfigError(name, config)?.message ?? state.failedConnections[name],
				};
			}),
		);
	}

	/** Status shown for a server whose transport this deployment refuses to run: visible, but never usable. */
	private _blockedServerStatus(name: string, config: McpServerConfig, disabled: DisabledSets): McpServerStatus {
		return {
			name,
			transport: this._transportOf(config),
			url: undefined,
			enabled: !disabled.servers.has(name),
			discovered: false,
			connectionOk: false,
			oauth: false,
			oauthConnected: false,
			oauthExpired: false,
			toolCount: 0,
			enabledToolCount: 0,
			tools: [],
			specPath: this._virtualServerDir(name),
			error: new McpTransportNotAllowedError(name).message,
		};
	}

	/** Whether the server exposes at least one known tool, from this session or an on-disk spec. */
	public async hasDiscoveredTools(projectId: string, server: string): Promise<boolean> {
		const state = await this._initializedState(projectId);
		const discovered = state.discovered[server];
		if (discovered) {
			return discovered.length > 0;
		}
		const fromDisk = await this._readSpecTools(server, state);
		return !!fromDisk?.length;
	}

	/** (Re)connects every configured server and rewrites the enabled per-tool specs. */
	public async discover(projectId?: string): Promise<void> {
		await this._discoverAll(projectId ? await this._initializedState(projectId) : this._currentState());
	}

	/** Re-discovers a single server (used after an admin connects an OAuth server). */
	public async discoverServer(projectId: string, server: string): Promise<void> {
		const state = await this._initializedState(projectId);
		const disabled = await this._loadDisabled(state);
		await this._discoverServer(server, disabled, undefined, state);
	}

	/** Rewrites the on-disk specs to reflect the current enablement (after an admin toggle). */
	public async applyEnablement(projectId: string, serverName?: string): Promise<void> {
		const state = await this._initializedState(projectId);
		const disabled = await this._loadDisabled(state);
		const servers = serverName ? [serverName] : Object.keys(state.mcpServers);
		for (const name of servers) {
			if (state.discovered[name] === undefined) {
				await this._discoverServer(name, disabled, undefined, state);
			} else {
				await this._writeEnabledSpecs(name, disabled, state);
			}
		}
	}

	/**
	 * Makes a server usable by the calling user and returns the tools they may call. When nobody has
	 * connected the server yet the user's own OAuth token is used for discovery, so a project where
	 * no admin ever connected still works. Throws `McpAuthRequiredError` when the user must connect.
	 */
	public async connectForUser(opts: {
		projectId: string;
		userId: string;
		server: string;
		access?: McpAccess;
	}): Promise<string[]> {
		const { projectId, userId, server, access = ALL_MCP_ACCESS } = opts;
		const state = await this._initializedState(projectId);

		const config = state.mcpServers[server];
		if (!config) {
			const configured = this._configuredServerNames(state).join(', ') || '(none)';
			throw new Error(`MCP server "${server}" is not configured. Configured servers: ${configured}.`);
		}
		this._assertTransportAllowed(server, config);
		if (!isMcpServerGranted(access, server)) {
			throw new Error(`MCP server "${server}" is not available for your user group.`);
		}
		const disabled = await this._loadDisabled(state);
		if (disabled.servers.has(server)) {
			throw new Error(`MCP server "${server}" is disabled by the project admin.`);
		}

		const discoveryUserId = (await this._ensureOAuthFlag(server, config, state))
			? await this._claimDiscoveryForUser(projectId, userId, server, config)
			: undefined;
		await this._discoverServer(server, disabled, discoveryUserId, state);

		const error = state.failedConnections[server];
		if (error) {
			throw new Error(error);
		}
		return (state.discovered[server] ?? [])
			.filter(
				(tool) =>
					!disabled.tools.has(this._toolKey(server, tool.name)) &&
					isMcpToolGranted(access, server, tool.name),
			)
			.map((tool) => tool.name);
	}

	/** Checks the user can authenticate against an OAuth server and hands them discovery if it is unowned. */
	private async _claimDiscoveryForUser(
		projectId: string,
		userId: string,
		server: string,
		config: McpServerConfig,
	): Promise<string | undefined> {
		const token = await getValidAccessToken({
			userId,
			projectId,
			server,
			serverUrl: config.url!.toString(),
			staticClient: this._staticOAuthClient(server, config),
		});
		if (!token) {
			throw new McpAuthRequiredError(server);
		}
		const claimed = await claimMcpDiscoveryUser(projectId, server, userId);
		return claimed ? userId : undefined;
	}

	public async callTool(opts: {
		projectId: string;
		userId: string;
		server: string;
		tool: string;
		args: Record<string, unknown>;
		allowedServers?: string[] | null;
		access?: McpAccess;
		/** Cancels the request on servers reached over HTTP with the user's OAuth token; others only skip a call not sent yet. */
		signal?: AbortSignal;
	}): Promise<unknown> {
		const { projectId, userId, server, tool, args, allowedServers, access = ALL_MCP_ACCESS, signal } = opts;
		const state = await this._initializedState(projectId);

		const config = state.mcpServers[server];
		if (!config) {
			const configured = this._configuredServerNames(state).join(', ') || '(none)';
			throw new Error(`MCP server "${server}" is not configured. Configured servers: ${configured}.`);
		}
		this._assertTransportAllowed(server, config);
		if (allowedServers && !allowedServers.includes(server)) {
			throw new Error(`MCP server "${server}" is not available in this context.`);
		}
		if (!isMcpServerGranted(access, server)) {
			throw new Error(`MCP server "${server}" is not available for your user group.`);
		}
		if (!isMcpToolGranted(access, server, tool)) {
			throw new Error(`MCP tool "${tool}" on server "${server}" is not available for your user group.`);
		}
		const disabled = await this._loadDisabled(state);
		if (disabled.servers.has(server)) {
			throw new Error(`MCP server "${server}" is disabled by the project admin.`);
		}
		if (disabled.tools.has(this._toolKey(server, tool))) {
			throw new Error(`MCP tool "${tool}" on server "${server}" is disabled by the project admin.`);
		}

		await this._validateArgs(server, tool, args, state);

		try {
			if (await this._ensureOAuthFlag(server, config, state)) {
				return await this._callToolOAuth({ projectId, userId, server, tool, args, config, signal, state });
			}
			if (isCloud) {
				return await this._withPublicHttpClient(
					server,
					config,
					(client) => client.callTool({ name: tool, arguments: args }, undefined, { signal }),
					state,
					{ userId, signal, hasSideEffects: true },
				);
			}
			return await this._callToolMcporter(server, tool, args, signal, state);
		} catch (error) {
			if (error instanceof McpAuthRequiredError || signal?.aborted) {
				throw error;
			}
			logger.error(`MCP tool call failed: ${server}/${tool}`, {
				source: 'tool',
				projectId,
				context: { server, tool, error: String(error) },
			});
			throw error;
		}
	}

	private _createProjectState(projectId: string | null): ProjectMcpState {
		const state: ProjectMcpState = {
			projectId,
			projectPath: '',
			mcpJsonFilePath: '',
			mcpServers: {},
			runtimePromise: null,
			discovered: {},
			oauth: {},
			validators: new Map(),
			failedConnections: {},
			configError: null,
			fileWatcher: null,
			debouncedReload: () => {},
			initPromise: null,
			preferredTransport: new Map(),
			httpPool: new Map(),
			httpPoolGeneration: 0,
		};
		state.debouncedReload = debounce(() => {
			void this._reloadAndDiscover(state);
		}, 2000);
		return state;
	}

	private _currentState(): ProjectMcpState {
		if (this._activeProjectId) {
			const state = this._projects.get(this._activeProjectId);
			if (state) {
				return state;
			}
		}
		return this._defaultState;
	}

	/** An evicted state is never swept again, so nothing may be pooled on it. */
	private _isLiveState(state: ProjectMcpState): boolean {
		return (
			state === this._defaultState || (state.projectId !== null && this._projects.get(state.projectId) === state)
		);
	}

	private _configuredServerNames(state: ProjectMcpState): string[] {
		return Object.entries(state.mcpServers)
			.filter(([, config]) => this.isTransportAllowed(config))
			.map(([name]) => name);
	}

	private async _enabledServers(projectId: string, state: ProjectMcpState, access: McpAccess): Promise<string[]> {
		const configured = this._configuredServerNames(state).filter((name) => isMcpServerGranted(access, name));
		if (configured.length === 0) {
			return [];
		}
		const disabled = new Set(await getDisabledMcpServers(projectId));
		return configured.filter((name) => !disabled.has(name));
	}

	private _touchProject(projectId: string, state: ProjectMcpState): void {
		this._projects.delete(projectId);
		this._projects.set(projectId, state);
		while (this._projects.size > MAX_CACHED_PROJECTS) {
			const oldestKey = this._projects.keys().next().value;
			if (oldestKey === undefined || oldestKey === projectId) {
				break;
			}
			this._evictProject(oldestKey);
		}
	}

	private _evictProject(projectId: string): void {
		const state = this._projects.get(projectId);
		if (!state) {
			return;
		}
		this._projects.delete(projectId);
		if (state.fileWatcher) {
			state.fileWatcher.close();
			state.fileWatcher = null;
		}
		this._closePooledHttpClients(state);
		if (this._activeProjectId === projectId) {
			this._activeProjectId = null;
		}
	}

	private _closePooledHttpClients(state: ProjectMcpState): void {
		for (const entries of state.httpPool.values()) {
			for (const entry of entries) {
				void entry.client.close().catch(() => undefined);
			}
		}
		state.httpPool.clear();
		state.httpPoolGeneration += 1;
		state.preferredTransport.clear();
	}

	private async _callToolMcporter(
		server: string,
		tool: string,
		args: Record<string, unknown>,
		signal?: AbortSignal,
		state: ProjectMcpState = this._currentState(),
	): Promise<unknown> {
		const runtime = await this._ensureRegistered(server, state);
		signal?.throwIfAborted();
		return runtime.callTool(server, tool, { args });
	}

	private async _callToolOAuth(opts: {
		projectId: string;
		userId: string;
		server: string;
		tool: string;
		args: Record<string, unknown>;
		config: McpServerConfig;
		signal?: AbortSignal;
		state: ProjectMcpState;
	}): Promise<unknown> {
		const { projectId, userId, server, tool, args, config, signal, state } = opts;
		const url = config.url!.toString();
		const token = await getValidAccessToken({
			userId,
			projectId,
			server,
			serverUrl: url,
			staticClient: this._staticOAuthClient(server, config),
		});
		if (!token) {
			throw new McpAuthRequiredError(server);
		}

		try {
			return await this._withHttpClient(
				server,
				config,
				this._httpHeaders(config, token),
				(client) => client.callTool({ name: tool, arguments: args }, undefined, { signal }),
				state,
				{ userId, signal, hasSideEffects: true },
			);
		} catch (error) {
			if (isUnauthorizedError(error)) {
				await expireMcpUserToken(userId, projectId, server);
				throw new McpAuthRequiredError(server);
			}
			throw error;
		}
	}

	/**
	 * Validates the call arguments against the tool's discovered JSON Schema before dispatching.
	 * When no schema is known (e.g. a server that failed discovery) the call proceeds unvalidated
	 * so the remote server stays the ultimate authority.
	 */
	private async _validateArgs(
		server: string,
		tool: string,
		args: Record<string, unknown>,
		state: ProjectMcpState = this._currentState(),
	): Promise<void> {
		const schema = await this._toolInputSchema(server, tool, state);
		if (!schema) {
			return;
		}
		const validate = this._getValidator(server, tool, schema, state);
		if (!validate) {
			return;
		}
		try {
			if (await validate(args)) {
				return;
			}
		} catch (error) {
			const issues = ((error as { errors?: ErrorObject[] }).errors ?? []).map(formatSchemaError);
			if (issues.length) {
				throw new McpArgsValidationError(server, tool, issues);
			}
			throw error;
		}
		if (validate.errors?.length === 0) {
			return;
		}
		const issues = (validate.errors ?? []).map(formatSchemaError);
		throw new McpArgsValidationError(
			server,
			tool,
			issues.length ? issues : ['arguments do not match the tool schema'],
		);
	}

	/** Resolves a tool's input schema from this session's discovery, falling back to the on-disk spec. */
	private async _toolInputSchema(
		server: string,
		tool: string,
		state: ProjectMcpState,
	): Promise<Record<string, unknown> | null> {
		const discovered = state.discovered[server]?.find((entry) => entry.name === tool);
		if (discovered?.inputSchema && typeof discovered.inputSchema === 'object') {
			return discovered.inputSchema as Record<string, unknown>;
		}
		return this._readToolSchemaFromDisk(server, tool, state);
	}

	private async _readToolSchemaFromDisk(
		server: string,
		tool: string,
		state: ProjectMcpState,
	): Promise<Record<string, unknown> | null> {
		const file = this._toolFilePath(server, tool, state);
		if (!existsSync(file)) {
			return null;
		}
		try {
			const doc = JSON.parse(await readFile(file, 'utf8'));
			const schema = doc?.paths?.[`/tools/${tool}`]?.post?.requestBody?.content?.['application/json']?.schema;
			return schema && typeof schema === 'object' ? (schema as Record<string, unknown>) : null;
		} catch {
			return null;
		}
	}

	/** Compiles and caches a validator for a tool schema, or null if the schema cannot be compiled. */
	private _getValidator(
		server: string,
		tool: string,
		schema: Record<string, unknown>,
		state: ProjectMcpState,
	): ValidateFunction | null {
		const key = this._toolKey(server, tool);
		const cached = state.validators.get(key);
		if (cached) {
			return cached;
		}
		try {
			const { $id: _id, ...schemaWithoutId } = schema;
			const validate = this._getAjv().compile(schemaWithoutId);
			state.validators.set(key, validate);
			return validate;
		} catch (error) {
			logger.warn(`MCP tool schema not validatable: ${server}/${tool}`, {
				source: 'tool',
				projectId: state.projectId ?? undefined,
				context: { server, tool, error: String(error) },
			});
			return null;
		}
	}

	private _getAjv(): Ajv2020 {
		if (!this._ajv) {
			this._ajv = new Ajv2020({ strict: false, allErrors: true, allowUnionTypes: true, validateFormats: false });
		}
		return this._ajv;
	}

	private _clearValidators(server: string, state: ProjectMcpState): void {
		const prefix = `${server}/`;
		for (const key of state.validators.keys()) {
			if (key.startsWith(prefix)) {
				state.validators.delete(key);
			}
		}
	}

	private async _initialize(
		projectId: string,
		state: ProjectMcpState,
		knownProjectPath?: string | null,
	): Promise<void> {
		if (knownProjectPath !== undefined && knownProjectPath !== null) {
			state.projectPath = knownProjectPath;
		} else {
			const project = await retrieveProjectById(projectId);
			state.projectPath = project.path || '';
		}
		state.mcpJsonFilePath = join(state.projectPath, ...MCPS_DIR, 'mcp.json');

		this._resetRuntime(state);
		await this._loadConfig(state);
		await this._ensureSpecs(state);
		this._setupFileWatcher(state);
	}

	private async _reloadAndDiscover(state: ProjectMcpState): Promise<void> {
		if (state.projectId && this._projects.get(state.projectId) !== state) {
			return;
		}
		try {
			this._resetRuntime(state);
			await this._loadConfig(state);
			await this._discoverAll(state);
		} catch (error) {
			logger.error(`MCP reload failed: ${String(error)}`, {
				source: 'tool',
				projectId: state.projectId ?? undefined,
			});
		}
	}

	private _resetRuntime(state: ProjectMcpState = this._currentState()): void {
		state.runtimePromise = null;
		state.oauth = {};
		state.validators.clear();
		this._closePooledHttpClients(state);
	}

	private _resetDiscovery(state: ProjectMcpState = this._currentState()): void {
		state.discovered = {};
		state.failedConnections = {};
	}

	private async _loadConfig(state: ProjectMcpState = this._currentState()): Promise<void> {
		if (!state.mcpJsonFilePath || !existsSync(state.mcpJsonFilePath)) {
			state.mcpServers = {};
			state.configError = null;
			return;
		}

		try {
			const fileContent = await readFile(state.mcpJsonFilePath, 'utf8');
			const envVars = state.projectId ? await getEnvVars(state.projectId) : {};
			state.mcpServers = parseMcpServers(fileContent, envVars);
			state.configError = null;
		} catch (error) {
			state.configError = this._formatConfigError(error);
			logger.error(`MCP config parse failed: ${state.mcpJsonFilePath}`, {
				source: 'tool',
				projectId: state.projectId ?? undefined,
				context: { error: String(error) },
			});
			state.mcpServers = {};
		}
	}

	private _formatConfigError(error: unknown): string {
		if (error instanceof SyntaxError) {
			return `Invalid JSON in agent/mcps/mcp.json: ${error.message}`;
		}
		if (error instanceof Error) {
			return `Invalid agent/mcps/mcp.json: ${error.message}`;
		}
		return `Invalid agent/mcps/mcp.json: ${String(error)}`;
	}

	/** Discovers servers that don't yet have a specs folder on disk, leaving existing ones intact. */
	private async _ensureSpecs(state: ProjectMcpState): Promise<void> {
		await this._ensureGitignore(state);
		const missing = Object.keys(state.mcpServers).filter((name) => !existsSync(this._serverDir(name, state)));
		if (missing.length === 0) {
			return;
		}
		const disabled = await this._loadDisabled(state);
		await Promise.all(missing.map((name) => this._discoverServer(name, disabled, undefined, state)));
	}

	private async _discoverAll(state: ProjectMcpState = this._currentState()): Promise<void> {
		state.failedConnections = {};
		await this._ensureGitignore(state);
		const disabled = await this._loadDisabled(state);
		await Promise.all(
			Object.keys(state.mcpServers).map((name) => this._discoverServer(name, disabled, undefined, state)),
		);
	}

	private async _discoverServer(
		name: string,
		disabled: DisabledSets,
		discoveryUserId: string | undefined,
		state: ProjectMcpState,
	): Promise<void> {
		const config = state.mcpServers[name];
		if (!config) {
			return;
		}

		this._clearValidators(name, state);

		try {
			state.discovered[name] = await this._listTools(name, config, discoveryUserId, state);
			delete state.failedConnections[name];
		} catch (error) {
			if (error instanceof McpAuthRequiredError) {
				state.failedConnections[name] =
					'OAuth connection required — connect this server to discover its tools.';
			} else if (isServerConfigError(error)) {
				state.failedConnections[name] = error.message;
			} else {
				if (isUnauthorizedError(error) && !this._hasStaticAuth(config)) {
					state.oauth[name] = true;
				}
				state.failedConnections[name] = (error as Error).message;
				logger.error(`MCP discovery failed: ${name}`, {
					source: 'tool',
					projectId: state.projectId ?? undefined,
					context: { server: name, error: (error as Error).message },
				});
			}
			state.discovered[name] = state.discovered[name] ?? [];
		}

		await this._writeEnabledSpecs(name, disabled, state);
	}

	/** Lists the tools of a server, using the discovery user's OAuth token for OAuth-protected servers. */
	private async _listTools(
		name: string,
		config: McpServerConfig,
		discoveryUserId: string | undefined,
		state: ProjectMcpState,
	): Promise<McpToolDefinition[]> {
		if (await this._ensureOAuthFlag(name, config, state)) {
			const token = await this._discoveryToken(name, config, discoveryUserId, state);
			if (!token) {
				throw new McpAuthRequiredError(name);
			}
			return this._withHttpClient(
				name,
				config,
				this._httpHeaders(config, token),
				async (client) => {
					const result = await client.listTools();
					return result.tools.map((tool) => ({
						name: tool.name,
						description: tool.description,
						inputSchema: tool.inputSchema,
						readOnly: tool.annotations?.readOnlyHint,
					}));
				},
				state,
				{ userId: discoveryUserId, retryAnyNonAuthError: true },
			);
		}

		if (isCloud) {
			return this._withPublicHttpClient(
				name,
				config,
				async (client) => {
					const result = await client.listTools();
					return result.tools.map((tool) => ({
						name: tool.name,
						description: tool.description,
						inputSchema: tool.inputSchema,
						readOnly: tool.annotations?.readOnlyHint,
					}));
				},
				state,
				{ userId: discoveryUserId, retryAnyNonAuthError: true },
			);
		}
		const runtime = await this._ensureRegistered(name, state);
		const tools = await runtime.listTools(name, { includeSchema: true });
		return tools.map((tool) => ({ name: tool.name, description: tool.description, inputSchema: tool.inputSchema }));
	}

	private async _discoveryToken(
		server: string,
		config: McpServerConfig,
		preferredUserId: string | undefined,
		state: ProjectMcpState,
	): Promise<string | null> {
		if (!state.projectId) {
			return null;
		}
		const userId = preferredUserId ?? (await getMcpOAuthClient(state.projectId, server))?.discoveryUserId;
		if (!userId) {
			return null;
		}
		return getValidAccessToken({
			userId,
			projectId: state.projectId,
			server,
			serverUrl: config.url!.toString(),
			staticClient: this._staticOAuthClient(server, config),
		});
	}

	/**
	 * Resolves and caches whether a server needs per-user OAuth. A server that already carries a
	 * static credential in `mcp.json` (e.g. an `Authorization` or `x-api-key` header) is treated as
	 * pre-authenticated for everyone — no per-user token is required even if it advertises OAuth.
	 * A declared `oauth` block wins over static headers: the server is always OAuth, without probing metadata.
	 */
	private async _ensureOAuthFlag(name: string, config: McpServerConfig, state: ProjectMcpState): Promise<boolean> {
		if (state.oauth[name] !== undefined) {
			return state.oauth[name];
		}
		if (this._transportOf(config) !== 'http' || !config.url) {
			state.oauth[name] = false;
			return false;
		}
		if (config.oauth) {
			state.oauth[name] = true;
			return true;
		}
		state.oauth[name] = !this._hasStaticAuth(config) && (await isOAuthServer(config.url.toString()));
		return state.oauth[name];
	}

	/** The pre-registered OAuth client of a server, refusing one whose environment variables are not set. */
	private _staticOAuthClient(name: string, config: McpServerConfig): McpOAuthClientConfig | undefined {
		const error = this._oauthConfigError(name, config);
		if (error) {
			throw error;
		}
		return config.oauth;
	}

	private _oauthConfigError(name: string, config: McpServerConfig): McpOAuthConfigError | undefined {
		const values = [config.oauth?.clientId, config.oauth?.clientSecret].filter((value) => value !== undefined);
		const missingVariables = values.flatMap((value) =>
			[...value.matchAll(/\$\{(\w+)\}/g)].map((match) => match[1]),
		);
		return missingVariables.length ? new McpOAuthConfigError(name, missingVariables) : undefined;
	}

	/** Whether the server config supplies its own credential, removing the need for per-user OAuth. */
	private _hasStaticAuth(config: McpServerConfig): boolean {
		return Object.keys(config.headers ?? {}).some((key) => {
			const name = key.toLowerCase();
			return name === 'authorization' || name === 'x-api-key' || name === 'api-key' || name.includes('token');
		});
	}

	/**
	 * Cloud reaches HTTP servers through its own client rather than mcporter, which cannot be given
	 * the public-only fetch, so a project cannot point a server at an internal address.
	 */
	private _withPublicHttpClient<T>(
		name: string,
		config: McpServerConfig,
		fn: (client: Client) => Promise<T>,
		state: ProjectMcpState,
		options?: HttpClientCallOptions,
	) {
		this._assertTransportAllowed(name, config);
		this._assertHeadersResolved(name, config);
		return this._withHttpClient(name, config, config.headers ?? {}, fn, state, options);
	}

	private async _withHttpClient<T>(
		server: string,
		config: McpServerConfig,
		headers: Record<string, string>,
		fn: (client: Client) => Promise<T>,
		state: ProjectMcpState,
		options: HttpClientCallOptions = {},
	): Promise<T> {
		const poolKey = buildHttpPoolKey(server, config.url!.toString(), config.transport, headers, options.userId);
		const pooled = this._checkoutHttpClient(state, poolKey);
		if (pooled) {
			try {
				const result = await fn(pooled.client);
				this._checkinHttpClient(state, poolKey, pooled, options.signal);
				return result;
			} catch (error) {
				void pooled.client.close().catch(() => undefined);
				if (isUnauthorizedError(error) || options.signal?.aborted || !canRetryOnFreshClient(error, options)) {
					throw error;
				}
			}
		}

		const poolGeneration = state.httpPoolGeneration;
		const client = await this._connectHttpClient(state, server, config, { headers });
		const entry: PooledHttpClient = { client, createdAt: Date.now(), lastUsedAt: Date.now(), poolGeneration };
		try {
			const result = await fn(client);
			this._checkinHttpClient(state, poolKey, entry, options.signal);
			return result;
		} catch (error) {
			void client.close().catch(() => undefined);
			throw error;
		}
	}

	private _checkoutHttpClient(state: ProjectMcpState, poolKey: string): PooledHttpClient | undefined {
		const bucket = state.httpPool.get(poolKey);
		if (!bucket?.length) {
			return undefined;
		}
		const now = Date.now();
		while (bucket.length > 0) {
			const entry = bucket.pop()!;
			if (isPooledClientFresh(entry, now)) {
				if (bucket.length === 0) {
					state.httpPool.delete(poolKey);
				}
				return entry;
			}
			void entry.client.close().catch(() => undefined);
		}
		state.httpPool.delete(poolKey);
		return undefined;
	}

	private _checkinHttpClient(
		state: ProjectMcpState,
		poolKey: string,
		entry: PooledHttpClient,
		signal?: AbortSignal,
	): void {
		const now = Date.now();
		if (
			signal?.aborted ||
			now - entry.createdAt > HTTP_POOL_MAX_AGE_MS ||
			entry.poolGeneration !== state.httpPoolGeneration ||
			!this._isLiveState(state)
		) {
			void entry.client.close().catch(() => undefined);
			return;
		}
		entry.lastUsedAt = now;
		let bucket = state.httpPool.get(poolKey);
		if (!bucket) {
			while (state.httpPool.size >= HTTP_POOL_MAX_KEYS_PER_PROJECT) {
				const oldestKey = state.httpPool.keys().next().value;
				if (oldestKey === undefined) {
					break;
				}
				const evicted = state.httpPool.get(oldestKey) ?? [];
				state.httpPool.delete(oldestKey);
				for (const item of evicted) {
					void item.client.close().catch(() => undefined);
				}
			}
			bucket = [];
			state.httpPool.set(poolKey, bucket);
		}
		if (bucket.length >= HTTP_POOL_MAX_IDLE_PER_KEY) {
			void entry.client.close().catch(() => undefined);
			return;
		}
		bucket.push(entry);
		this._stopHttpPoolSweep ??= repeatInBackground(
			'MCP HTTP client pool sweep',
			Effect.sync(() => this._closeIdleHttpClients()),
			HTTP_POOL_IDLE_TTL_MS,
		);
	}

	private _closeIdleHttpClients(): void {
		const now = Date.now();
		for (const state of [this._defaultState, ...this._projects.values()]) {
			for (const [poolKey, bucket] of state.httpPool) {
				const fresh = bucket.filter((entry) => isPooledClientFresh(entry, now));
				for (const entry of bucket) {
					if (!fresh.includes(entry)) {
						void entry.client.close().catch(() => undefined);
					}
				}
				if (fresh.length === 0) {
					state.httpPool.delete(poolKey);
				} else {
					state.httpPool.set(poolKey, fresh);
				}
			}
		}
	}

	/** Like mcporter, falls back to SSE when a server refuses streamable HTTP for a reason other than auth. */
	private async _connectHttpClient(
		state: ProjectMcpState,
		server: string,
		config: McpServerConfig,
		requestInit: RequestInit,
	): Promise<Client> {
		const url = new URL(config.url!.toString());
		const connectSse = () => connectClient(new SSEClientTransport(url, { requestInit, fetch: mcpFetch }));
		const connectStreamable = () =>
			connectClient(new StreamableHTTPClientTransport(url, { requestInit, fetch: mcpFetch }));

		if (config.transport === 'sse') {
			return connectSse();
		}

		const preferred = state.preferredTransport.get(server);
		if (preferred === 'sse') {
			try {
				return await connectSse();
			} catch (error) {
				if (isUnauthorizedError(error)) {
					throw error;
				}
				state.preferredTransport.delete(server);
				const client = await connectStreamable();
				state.preferredTransport.set(server, 'streamable-http');
				return client;
			}
		}

		try {
			const client = await connectStreamable();
			state.preferredTransport.set(server, 'streamable-http');
			return client;
		} catch (error) {
			if (isUnauthorizedError(error)) {
				throw error;
			}
			const client = await connectSse();
			state.preferredTransport.set(server, 'sse');
			return client;
		}
	}

	private _httpHeaders(config: McpServerConfig, token: string): Record<string, string> {
		return { ...(config.headers ?? {}), Authorization: `Bearer ${token}` };
	}

	/**
	 * Writes one OpenAPI spec file per enabled tool, removing any stale spec files.
	 * A read-only project folder degrades the server to unusable rather than failing the caller.
	 */
	private async _writeEnabledSpecs(name: string, disabled: DisabledSets, state: ProjectMcpState): Promise<void> {
		const config = state.mcpServers[name];
		if (!config) {
			return;
		}

		try {
			await this._writeSpecFiles(name, config, disabled, state);
		} catch (error) {
			const message = (error as Error).message;
			state.failedConnections[name] = `Cannot write tool specs to ${this._virtualServerDir(name)}: ${message}`;
			logger.error(`MCP spec write failed: ${name}`, {
				source: 'tool',
				projectId: state.projectId ?? undefined,
				context: { server: name, error: message },
			});
		}
	}

	private async _writeSpecFiles(
		name: string,
		config: McpServerConfig,
		disabled: DisabledSets,
		state: ProjectMcpState,
	): Promise<void> {
		const dir = this._serverDir(name, state);
		await mkdir(dir, { recursive: true });
		await this._clearSpecFiles(dir);

		if (disabled.servers.has(name)) {
			return;
		}

		const transport = this._transportOf(config);
		const tools = state.discovered[name] ?? [];
		await Promise.all(
			tools
				.filter((tool) => !disabled.tools.has(this._toolKey(name, tool.name)))
				.map((tool) => {
					const doc = buildMcpOpenApiDocument({ serverName: name, transport, tools: [tool] });
					return writeFile(this._toolFilePath(name, tool.name, state), JSON.stringify(doc, null, 2), 'utf8');
				}),
		);
	}

	private async _clearSpecFiles(dir: string): Promise<void> {
		try {
			const files = await readdir(dir);
			await Promise.all(files.filter((file) => file.endsWith('.json')).map((file) => unlink(join(dir, file))));
		} catch {
			// Nothing to clear
		}
	}

	private async _serverToolSummaries(
		name: string,
		disabled: DisabledSets,
		state: ProjectMcpState,
	): Promise<McpToolSummary[]> {
		const tools = state.discovered[name] ?? (await this._readSpecTools(name, state)) ?? [];
		return tools.map((tool) => ({
			name: tool.name,
			description: tool.description,
			readOnly: tool.readOnly,
			enabled: !disabled.servers.has(name) && !disabled.tools.has(this._toolKey(name, tool.name)),
		}));
	}

	private async _readSpecTools(name: string, state: ProjectMcpState): Promise<OpenApiToolInfo[] | null> {
		const dir = this._serverDir(name, state);
		if (!existsSync(dir)) {
			return null;
		}
		try {
			const files = (await readdir(dir)).filter((file) => file.endsWith('.json'));
			const tools: OpenApiToolInfo[] = [];
			for (const file of files) {
				const content = await readFile(join(dir, file), 'utf8');
				tools.push(...extractToolsFromOpenApi(JSON.parse(content)));
			}
			return tools;
		} catch {
			return null;
		}
	}

	private async _loadDisabled(state: ProjectMcpState): Promise<DisabledSets> {
		if (!state.projectId) {
			return { servers: new Set(), tools: new Set() };
		}
		const [servers, tools] = await Promise.all([
			getDisabledMcpServers(state.projectId),
			getDisabledMcpTools(state.projectId),
		]);
		return { servers: new Set(servers), tools: new Set(tools) };
	}

	/**
	 * Registers a server on the current session and hands back the runtime it was registered on,
	 * so callers act on that exact instance instead of re-reading a field a reload may have swapped.
	 */
	private async _ensureRegistered(name: string, state: ProjectMcpState = this._currentState()): Promise<Runtime> {
		const config = state.mcpServers[name];
		if (!config) {
			throw new Error(`MCP server "${name}" is not configured.`);
		}
		this._assertTransportAllowed(name, config);
		this._assertHeadersResolved(name, config);
		const session = await this._session(state);
		if (!session.registered.has(name)) {
			session.runtime.registerDefinition(this._toServerDefinition(name, config), { overwrite: true });
			session.registered.add(name);
		}
		return session.runtime;
	}

	/** Memoizes the in-flight session so concurrent callers share one runtime instead of each building their own. */
	private _session(state: ProjectMcpState): Promise<RuntimeSession> {
		if (!state.runtimePromise) {
			const creation = createRuntime()
				.then((runtime) => ({ runtime, registered: new Set<string>() }))
				.catch((error) => {
					if (state.runtimePromise === creation) {
						state.runtimePromise = null;
					}
					throw error;
				});
			state.runtimePromise = creation;
		}
		return state.runtimePromise;
	}

	private _toServerDefinition(name: string, config: McpServerConfig): ServerDefinition {
		if (this._transportOf(config) === 'http') {
			return {
				name,
				command: {
					kind: 'http',
					url: config.url!,
					headers: config.headers,
				},
				source: { kind: 'local', path: '<adhoc>' },
			};
		}

		return {
			name,
			command: {
				kind: 'stdio',
				command: config.command || '',
				args: config.args || [],
				cwd: process.cwd(),
			},
			env: config.env,
		};
	}

	private _serverOrigin(config: McpServerConfig): string | undefined {
		if (this._transportOf(config) !== 'http' || !config.url) {
			return undefined;
		}
		return new URL(config.url.toString()).origin;
	}

	private _transportOf(config: McpServerConfig): McpTransport {
		const isHttp =
			config.type === 'http' || (config.transport !== undefined && HTTP_TRANSPORTS.includes(config.transport));
		return isHttp ? 'http' : 'stdio';
	}

	private _assertTransportAllowed(name: string, config: McpServerConfig): void {
		if (!this.isTransportAllowed(config)) {
			throw new McpTransportNotAllowedError(name);
		}
	}

	private _assertHeadersResolved(name: string, config: McpServerConfig): void {
		if (!isCloud) {
			return;
		}
		const variables = Object.values(config.headers ?? {}).flatMap(runtimeEnvReferences);
		if (variables.length > 0) {
			throw new McpHeaderVariableError(name, [...new Set(variables)]);
		}
	}

	private _toolKey(server: string, tool: string): string {
		return `${server}/${tool}`;
	}

	private _serverDir(name: string, state: ProjectMcpState = this._currentState()): string {
		return this._containedPath(this._mcpsDir(state), name);
	}

	private _toolFilePath(name: string, tool: string, state: ProjectMcpState = this._currentState()): string {
		return this._containedPath(this._serverDir(name, state), `${this._toolSpecFileName(tool)}.json`);
	}

	private _virtualServerDir(name: string): string {
		return `/${[...MCPS_DIR, name].join('/')}`;
	}

	private _mcpsDir(state: ProjectMcpState): string {
		return join(state.projectPath, ...MCPS_DIR);
	}

	private _toolSpecFileName(tool: string): string {
		const name = tool || 'tool';
		try {
			return encodeURIComponent(name);
		} catch {
			return Buffer.from(name).toString('base64url');
		}
	}

	private _containedPath(base: string, ...segments: string[]): string {
		const resolvedBase = resolve(base);
		const target = resolve(resolvedBase, ...segments);
		if (!isWithinDirectory(resolvedBase, target)) {
			throw new Error(`Resolved MCP path escapes ${resolvedBase}${sep}`);
		}
		return target;
	}

	private async _ensureGitignore(state: ProjectMcpState): Promise<void> {
		const dir = join(state.projectPath, ...MCPS_DIR);
		if (!existsSync(dir)) {
			return;
		}
		const gitignorePath = join(dir, '.gitignore');
		if (existsSync(gitignorePath)) {
			return;
		}
		try {
			await writeFile(gitignorePath, GITIGNORE_CONTENT, 'utf8');
		} catch {
			// Best-effort
		}
	}

	private _setupFileWatcher(state: ProjectMcpState): void {
		if (!state.mcpJsonFilePath || !existsSync(state.mcpJsonFilePath)) {
			return;
		}

		try {
			state.fileWatcher = watch(state.mcpJsonFilePath, (eventType) => {
				if (eventType === 'change') {
					state.debouncedReload();
				}
			});
		} catch (error) {
			logger.error(`MCP file watcher setup failed: ${String(error)}`, {
				source: 'tool',
				projectId: state.projectId ?? undefined,
				context: { path: state.mcpJsonFilePath, error: String(error) },
			});
		}
	}
}

export const mcpService = new McpService();

async function connectClient(transport: Transport): Promise<Client> {
	const client = new Client({ name: 'nao', version: '1.0.0' }, { capabilities: {} });
	try {
		await client.connect(transport);
	} catch (error) {
		await transport.close().catch(() => undefined);
		throw error;
	}
	return client;
}
