import { Readable } from 'node:stream';
import { pipeline } from 'node:stream/promises';
import type { ReadableStream as NodeReadableStream } from 'node:stream/web';

import { createMcpHandler } from '@modelcontextprotocol/server';
import { SKILLS_EXTENSION_ID } from '@modelcontextprotocol/server/ext/skills';
import type { FastifyReply, FastifyRequest } from 'fastify';

import type { App } from '../app';
import { resolveMcpFacingOrigin } from '../env';
import { getMcpEndpointSettings } from '../queries/mcp-endpoint.queries';
import { getUserRoleInProject } from '../queries/project.queries';
import { assertProjectCloudBillingAccess } from '../services/cloud-billing-access.service';
import type { McpUserRole } from '../types/mcp-endpoint';
import { resolveMcpIdentity } from './auth';
import { getMcpAppsBundle, MCP_APPS_SCRIPT_PATH } from './embed/mcp-apps-bundle';
import { resolveMcpProjectId } from './project';
import { createMcpServer } from './server';

declare module 'fastify' {
	interface FastifyRequest {
		mcpUserId: string;
		mcpProjectId: string;
		mcpRole: McpUserRole;
	}
}

/** `/mcp/:projectId` scopes the endpoint to one project; bare `/mcp` still works for single-project users. */
const MCP_ENDPOINT_PATHS = ['/', '/:projectId'];

export const mcpServerRoutes = async (app: App) => {
	app.get(MCP_APPS_SCRIPT_PATH, async (_request, reply) => {
		return reply
			.header('content-type', 'application/javascript; charset=utf-8')
			.header('cache-control', 'public, max-age=3600, immutable')
			.send(getMcpAppsBundle());
	});

	await app.register(async (authenticated) => {
		authenticated.addHook('preHandler', requireAuthenticatedMcpUser);

		for (const path of MCP_ENDPOINT_PATHS) {
			authenticated.post(path, (request, reply) => handleMcpRequest(request, reply));

			authenticated.get(path, (_request, reply) => replyMethodNotAllowed(reply));
			authenticated.delete(path, (_request, reply) => replyMethodNotAllowed(reply));
		}
	});
};

async function requireAuthenticatedMcpUser(request: FastifyRequest, reply: FastifyReply): Promise<void> {
	const identity = await resolveMcpIdentity(request);
	if (!identity) {
		replyUnauthorized(request, reply);
		return;
	}
	const { userId, projectId } = identity;
	request.actorUserId = userId;

	const { projectId: requestedProjectId } = request.params as { projectId?: string };
	if (projectId && requestedProjectId && requestedProjectId !== projectId) {
		reply.status(403).send({ error: 'You do not have access to this MCP endpoint.' });
		return;
	}
	const resolution = await resolveMcpProjectId(userId, projectId ?? requestedProjectId, mcpBaseUrl(request));
	if ('error' in resolution) {
		reply.status(400).send({ error: resolution.error });
		return;
	}

	const role = await getUserRoleInProject(resolution.projectId, userId);
	if (!role || role === 'viewer') {
		reply.status(403).send({ error: 'You do not have access to this MCP endpoint.' });
		return;
	}

	request.mcpUserId = userId;
	request.mcpProjectId = resolution.projectId;
	request.mcpRole = role;
}

async function handleMcpRequest(request: FastifyRequest, reply: FastifyReply): Promise<void> {
	await assertProjectCloudBillingAccess(request.mcpProjectId, request.mcpUserId);
	const settings = await getMcpEndpointSettings(request.mcpProjectId);
	if (!settings.enabled) {
		reply.status(503).send({ error: 'MCP is disabled for this workspace.' });
		return;
	}

	const handler = createMcpHandler(() =>
		createMcpServer(request.mcpUserId, request.mcpProjectId, request.mcpRole, settings, {
			chartDataMode: isChartDataModeRequest(request),
			clientSupportsSkills: clientDeclaresSkills(request.body),
			connectorUrl: connectorUrl(request),
		}),
	);
	const aborted = new AbortController();
	reply.raw.on('close', () => {
		aborted.abort();
		handler.close().catch(() => {});
	});

	const response = await handler.fetch(toWebRequest(request, aborted.signal), { parsedBody: request.body });
	reply.hijack();
	await sendWebResponse(reply, response);
}

/** The SDK serves Web `Request`s; the body is already parsed by Fastify and passed alongside. */
function toWebRequest(request: FastifyRequest, signal: AbortSignal): Request {
	const headers = new Headers();
	for (const [name, value] of Object.entries(request.headers)) {
		if (BODY_FRAMING_HEADERS.has(name) || value === undefined) {
			continue;
		}
		for (const item of Array.isArray(value) ? value : [value]) {
			headers.append(name, item);
		}
	}
	const url = new URL(request.url, `${request.protocol}://${request.host}`);
	return new Request(url, { method: request.method, headers, signal });
}

const BODY_FRAMING_HEADERS = new Set(['content-length', 'transfer-encoding', 'connection']);

async function sendWebResponse(reply: FastifyReply, response: Response): Promise<void> {
	reply.raw.writeHead(response.status, Object.fromEntries(response.headers));
	if (!response.body) {
		reply.raw.end();
		return;
	}
	await pipeline(Readable.fromWeb(response.body as unknown as NodeReadableStream), reply.raw).catch(() => {});
}

function isChartDataModeRequest(request: FastifyRequest): boolean {
	const { chart_output } = request.query as { chart_output?: string };
	return chart_output?.toLowerCase() === 'data';
}

/** 2026-07-28 clients send their capabilities with every request; 2025-era clients only at `initialize`. */
function clientDeclaresSkills(body: unknown): boolean {
	const meta = (body as { params?: { _meta?: Record<string, unknown> } } | null)?.params?._meta;
	const capabilities = meta?.[CLIENT_CAPABILITIES_META_KEY] as { extensions?: Record<string, unknown> } | undefined;
	return capabilities?.extensions?.[SKILLS_EXTENSION_ID] !== undefined;
}

const CLIENT_CAPABILITIES_META_KEY = 'io.modelcontextprotocol/clientCapabilities';

function replyMethodNotAllowed(reply: FastifyReply) {
	return reply
		.status(405)
		.header('Allow', 'POST')
		.send({
			jsonrpc: '2.0',
			error: { code: -32000, message: 'Method not allowed in stateless mode.' },
			id: null,
		});
}

/** The endpoint URL as the client called it: a known MCP origin, never the raw Host header, plus the requested path. */
function connectorUrl(request: FastifyRequest): string {
	return `${resolveMcpFacingOrigin(request.host)}${request.url}`;
}

function mcpBaseUrl(request: FastifyRequest): string {
	return `${resolveMcpFacingOrigin(request.host)}/mcp`;
}

function replyUnauthorized(request: FastifyRequest, reply: FastifyReply) {
	const origin = resolveMcpFacingOrigin(request.host);
	const wwwAuth = `Bearer resource_metadata="${origin}/.well-known/oauth-protected-resource"`;
	return reply
		.status(401)
		.header('WWW-Authenticate', wwwAuth)
		.header('Access-Control-Expose-Headers', 'WWW-Authenticate')
		.send({ error: 'Unauthorized. Provide a valid Bearer token in the Authorization header.' });
}
