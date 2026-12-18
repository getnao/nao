import { Client, type FetchLike, StreamableHTTPClientTransport } from '@modelcontextprotocol/client';
import { McpServer } from '@modelcontextprotocol/server';
import { SKILLS_EXTENSION_ID } from '@modelcontextprotocol/server/ext/skills';
import fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const testState = vi.hoisted(() => ({
	identity: { userId: 'user-1' } as { userId: string; projectId?: string } | null,
	projects: [] as Array<{ id: string; name: string }>,
	roles: {} as Record<string, string | null>,
	createdForProjects: [] as string[],
	clientSupportsSkills: [] as Array<boolean | undefined>,
	assertProjectCloudBillingAccess: vi.fn(),
}));

vi.mock('../../src/db/db', () => ({ db: {} }));

vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn(), info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
	serializeError: (error: unknown) => String(error),
}));

vi.mock('../../src/mcp/auth', () => ({
	resolveMcpIdentity: async () => testState.identity,
}));

vi.mock('../../src/queries/project.queries', () => ({
	listUserProjects: async () => testState.projects,
	getUserRoleInProject: async (projectId: string) => testState.roles[projectId] ?? null,
}));

vi.mock('../../src/queries/mcp-endpoint.queries', () => ({
	getMcpEndpointSettings: async () => ({
		enabled: true,
		subAgentModeEnabled: true,
		contextLayerModeEnabled: true,
	}),
}));

vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: testState.assertProjectCloudBillingAccess,
}));

vi.mock('../../src/mcp/server', () => ({
	createMcpServer: async (
		_userId: string,
		projectId: string,
		_role: string,
		_settings: unknown,
		options: { clientSupportsSkills?: boolean },
	) => {
		testState.createdForProjects.push(projectId);
		testState.clientSupportsSkills.push(options.clientSupportsSkills);
		return new McpServer({ name: 'test', version: '0.0.0' });
	},
}));

vi.mock('../../src/mcp/embed/mcp-apps-bundle', () => ({
	MCP_APPS_SCRIPT_PATH: '/mcp-apps.js',
	getMcpAppsBundle: () => '',
}));

import { MCP_SERVER_URL } from '../../src/env';
import { resolveMcpProjectId } from '../../src/mcp/project';
import { mcpServerRoutes } from '../../src/mcp/routes';

const MCP_BASE_URL = MCP_SERVER_URL;

const SKILLS_EXTENSIONS = { [SKILLS_EXTENSION_ID]: {} };

const INITIALIZE_REQUEST = {
	jsonrpc: '2.0',
	id: 1,
	method: 'initialize',
	params: {
		protocolVersion: '2025-06-18',
		capabilities: {},
		clientInfo: { name: 'test-client', version: '0.0.0' },
	},
};

async function createApp() {
	const app = fastify();
	/** The MCP transport force-closes undrained requests after a delay, and `inject()`'s fake socket cannot. */
	app.addHook('onRequest', async (request) => {
		Object.assign(request.raw.socket, { destroySoon: () => undefined });
	});
	await app.register(mcpServerRoutes as never, { prefix: '/mcp' });
	await app.ready();
	return app;
}

async function postInitialize(app: Awaited<ReturnType<typeof createApp>>, url: string) {
	return app.inject({
		method: 'POST',
		url,
		headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
		payload: INITIALIZE_REQUEST,
	});
}

/** Sends an SDK client's HTTP requests through Fastify's `inject()`. */
function injectFetch(app: Awaited<ReturnType<typeof createApp>>): FetchLike {
	return async (url, init) => {
		const response = await app.inject({
			method: (init?.method ?? 'GET') as 'POST',
			url: new URL(url).pathname,
			headers: Object.fromEntries(new Headers(init?.headers)),
			payload: init?.body as string | undefined,
		});
		return new Response(response.rawPayload, {
			status: response.statusCode,
			headers: response.headers as Record<string, string>,
		});
	};
}

describe('resolveMcpProjectId', () => {
	beforeEach(() => {
		testState.projects = [];
	});

	it('uses the project id from the URL when given', async () => {
		testState.projects = [
			{ id: 'project-a', name: 'A' },
			{ id: 'project-b', name: 'B' },
		];

		await expect(resolveMcpProjectId('user-1', 'project-b', MCP_BASE_URL)).resolves.toEqual({
			projectId: 'project-b',
		});
	});

	it('falls back to the only project of the user', async () => {
		testState.projects = [{ id: 'project-a', name: 'A' }];

		await expect(resolveMcpProjectId('user-1', undefined, MCP_BASE_URL)).resolves.toEqual({
			projectId: 'project-a',
		});
	});

	it('lists the project-specific endpoints when the user belongs to several projects', async () => {
		testState.projects = [
			{ id: 'project-a', name: 'Sales' },
			{ id: 'project-b', name: 'Marketing' },
		];

		const resolution = await resolveMcpProjectId('user-1', undefined, MCP_BASE_URL);

		expect(resolution).toHaveProperty('error');
		const { error } = resolution as { error: string };
		expect(error).toContain(`Sales: ${MCP_BASE_URL}/project-a`);
		expect(error).toContain(`Marketing: ${MCP_BASE_URL}/project-b`);
	});

	it('reports when the user has no project', async () => {
		await expect(resolveMcpProjectId('user-1', undefined, MCP_BASE_URL)).resolves.toEqual({
			error: expect.stringContaining('No projects found'),
		});
	});
});

describe('MCP endpoint project scoping', () => {
	let app: Awaited<ReturnType<typeof createApp>>;

	beforeEach(async () => {
		testState.identity = { userId: 'user-1' };
		testState.projects = [
			{ id: 'project-a', name: 'Sales' },
			{ id: 'project-b', name: 'Marketing' },
		];
		testState.roles = { 'project-a': 'admin', 'project-b': 'user' };
		testState.createdForProjects = [];
		testState.clientSupportsSkills = [];
		testState.assertProjectCloudBillingAccess.mockReset();
		app = await createApp();
	});

	afterEach(async () => {
		await app.close();
	});

	it('serves the project named in the URL', async () => {
		const response = await postInitialize(app, '/mcp/project-b');

		expect(response.statusCode).toBe(200);
		expect(response.body).toContain('"serverInfo"');
		expect(testState.createdForProjects).toEqual(['project-b']);
		expect(testState.assertProjectCloudBillingAccess).toHaveBeenCalledOnce();
		expect(testState.assertProjectCloudBillingAccess).toHaveBeenCalledWith('project-b', 'user-1');
	});

	it.each([
		{ era: 'legacy', mode: 'legacy' as const, extensions: undefined, supportsSkills: false },
		{ era: 'legacy', mode: 'legacy' as const, extensions: SKILLS_EXTENSIONS, supportsSkills: false },
		{ era: 'modern', mode: { pin: '2026-07-28' }, extensions: undefined, supportsSkills: false },
		{ era: 'modern', mode: { pin: '2026-07-28' }, extensions: SKILLS_EXTENSIONS, supportsSkills: true },
	])(
		'connects $era protocol clients, seeing skills support: $supportsSkills',
		async ({ era, mode, extensions, supportsSkills }) => {
			const client = new Client(
				{ name: 'test-client', version: '0.0.0' },
				{ versionNegotiation: { mode }, capabilities: { extensions } },
			);

			await client.connect(
				new StreamableHTTPClientTransport(new URL('http://localhost/mcp/project-b'), {
					fetch: injectFetch(app),
				}),
			);
			await client.listTools();

			expect(client.getProtocolEra()).toBe(era);
			expect(testState.createdForProjects).toContain('project-b');
			expect(new Set(testState.clientSupportsSkills)).toEqual(new Set([supportsSkills]));
			await client.close();
		},
	);

	it('rejects a project with restricted cloud billing before creating the server', async () => {
		testState.assertProjectCloudBillingAccess.mockRejectedValueOnce(
			Object.assign(new Error('restricted'), { statusCode: 403 }),
		);

		const response = await postInitialize(app, '/mcp/project-b');

		expect(response.statusCode).toBe(403);
		expect(testState.createdForProjects).toEqual([]);
	});

	it('rejects the bare endpoint for users in several projects and points to the scoped URLs', async () => {
		const response = await postInitialize(app, '/mcp');

		expect(response.statusCode).toBe(400);
		expect(response.json().error).toContain(`${MCP_BASE_URL}/project-a`);
		expect(response.json().error).toContain(`${MCP_BASE_URL}/project-b`);
		expect(testState.createdForProjects).toEqual([]);
	});

	it('keeps the bare endpoint working for single-project users', async () => {
		testState.projects = [{ id: 'project-a', name: 'Sales' }];

		const response = await postInitialize(app, '/mcp');

		expect(response.statusCode).toBe(200);
		expect(testState.createdForProjects).toEqual(['project-a']);
	});

	it.each([
		{ url: '/mcp', status: 200 },
		{ url: '/mcp/project-a', status: 200 },
		{ url: '/mcp/project-b', status: 403 },
	])('limits a service identity to its bound project at $url', async ({ url, status }) => {
		testState.identity = { userId: 'user-1', projectId: 'project-a' };

		const response = await postInitialize(app, url);

		expect(response.statusCode).toBe(status);
		expect(testState.createdForProjects).toEqual(status === 200 ? ['project-a'] : []);
	});

	it('forbids projects the user is not a member of', async () => {
		const response = await postInitialize(app, '/mcp/project-of-someone-else');

		expect(response.statusCode).toBe(403);
		expect(testState.createdForProjects).toEqual([]);
	});

	it('forbids viewers of the requested project', async () => {
		testState.roles['project-b'] = 'viewer';

		const response = await postInitialize(app, '/mcp/project-b');

		expect(response.statusCode).toBe(403);
	});

	it('challenges unauthenticated requests on the scoped URL', async () => {
		testState.identity = null;

		const response = await postInitialize(app, '/mcp/project-a');

		expect(response.statusCode).toBe(401);
		expect(response.headers['www-authenticate']).toContain('/.well-known/oauth-protected-resource');
	});

	it('answers 405 to GET on the scoped URL like on the bare one', async () => {
		const response = await app.inject({ method: 'GET', url: '/mcp/project-a' });

		expect(response.statusCode).toBe(405);
	});
});
