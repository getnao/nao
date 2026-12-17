import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	registerContextLayerTools: vi.fn(),
	attachProjectSkills: vi.fn(),
	registerProjectSkillTools: vi.fn(),
	listUsableMcpServers: vi.fn(),
	registerProjectMcpServerTools: vi.fn(),
	resolveSemanticLayerMode: vi.fn(),
	resolveAvailableUserGroupAccess: vi.fn(),
}));

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/project.queries', () => ({
	getCustomBoundaries: vi.fn(async () => []),
	getProjectById: vi.fn(async () => ({
		path: '/project',
		agentSettings: { semanticLayer: { mode: 'disabled' } },
	})),
}));
vi.mock('../../src/services/semantic-layer.service', () => ({
	resolveSemanticLayerMode: mocks.resolveSemanticLayerMode,
}));
vi.mock('../../src/services/story-mount', () => ({ isCustomStoriesEnabled: () => true }));
vi.mock('../../src/services/user-group-availability.service', () => ({
	resolveAvailableUserGroupAccess: mocks.resolveAvailableUserGroupAccess,
}));
vi.mock('../../src/mcp/embed/ui-resources', () => ({ registerNaoMcpApps: vi.fn() }));
vi.mock('../../src/mcp/tools/asset-tools', () => ({ registerAssetTools: vi.fn() }));
vi.mock('../../src/mcp/tools/context-admin-tools', () => ({ registerContextAdminTools: vi.fn() }));
vi.mock('../../src/mcp/tools/context-layer', () => ({
	registerContextLayerTools: mocks.registerContextLayerTools,
}));
vi.mock('../../src/mcp/tools/project-skills', () => ({
	attachProjectSkills: mocks.attachProjectSkills,
	registerProjectSkillTools: mocks.registerProjectSkillTools,
}));
vi.mock('../../src/mcp/tools/project-mcp-servers', () => ({
	listUsableMcpServers: mocks.listUsableMcpServers,
	registerProjectMcpServerTools: mocks.registerProjectMcpServerTools,
}));
vi.mock('../../src/mcp/tools/member-budget', () => ({ registerMemberBudgetTools: vi.fn(async () => undefined) }));
vi.mock('../../src/mcp/tools/sub-agent', () => ({ registerSubAgentTools: vi.fn(async () => undefined) }));

import { createMcpServer, type McpRequestOptions } from '../../src/mcp/server';

describe('MCP server semantic layer mode', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listUsableMcpServers.mockResolvedValue([]);
		mocks.resolveAvailableUserGroupAccess.mockResolvedValue({
			features: [],
			semanticLayerModeOverride: 'exclusive',
		});
		mocks.resolveSemanticLayerMode.mockReturnValue('exclusive');
	});

	it("registers context-layer tools with the user's effective group override", async () => {
		const server = await createMcpServer('user-1', 'project-1', 'user', {
			enabled: true,
			subAgentModeEnabled: false,
			contextLayerModeEnabled: true,
		});

		expect(mocks.resolveAvailableUserGroupAccess).toHaveBeenCalledWith('project-1', 'user-1');
		expect(mocks.resolveSemanticLayerMode).toHaveBeenCalledWith(
			'/project',
			{ semanticLayer: { mode: 'disabled' } },
			'exclusive',
		);
		expect(mocks.registerContextLayerTools).toHaveBeenCalledWith(
			server,
			expect.objectContaining({ userId: 'user-1', projectId: 'project-1' }),
			[],
			'exclusive',
		);
	});
});

describe('MCP server project skills', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listUsableMcpServers.mockResolvedValue([]);
		mocks.resolveAvailableUserGroupAccess.mockResolvedValue({ features: [] });
	});

	it.each<[string, boolean, McpRequestOptions, boolean, boolean]>([
		['serves the extension and the tools', true, {}, true, true],
		['serves only the extension to clients that support it', true, { clientSupportsSkills: true }, true, false],
		['serves neither with context-layer mode off', false, {}, false, false],
	])('%s', async (_case, contextLayerModeEnabled, options, expectExtension, expectTools) => {
		await createMcpServer(
			'user-1',
			'project-1',
			'user',
			{ enabled: true, subAgentModeEnabled: false, contextLayerModeEnabled },
			options,
		);

		expect(mocks.attachProjectSkills).toHaveBeenCalledTimes(expectExtension ? 1 : 0);
		expect(mocks.registerProjectSkillTools).toHaveBeenCalledTimes(expectTools ? 1 : 0);
	});
});

describe('MCP server project MCP servers', () => {
	const mcpAccess = { mode: 'restricted', grants: [{ kind: 'server', server: 'linear' }] };

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.resolveAvailableUserGroupAccess.mockResolvedValue({ features: [], mcpAccess });
	});

	it.each<[string, boolean, string[], boolean]>([
		['proxies the servers the user may reach', true, ['linear'], true],
		['skips a user without any usable server', true, [], false],
		['skips them with context-layer mode off', false, ['linear'], false],
	])('%s', async (_case, contextLayerModeEnabled, servers, expectTools) => {
		mocks.listUsableMcpServers.mockResolvedValue(servers);

		const server = await createMcpServer('user-1', 'project-1', 'user', {
			enabled: true,
			subAgentModeEnabled: false,
			contextLayerModeEnabled,
		});

		expect(mocks.registerProjectMcpServerTools.mock.calls).toEqual(
			expectTools
				? [[server, expect.objectContaining({ projectId: 'project-1' }), { servers, access: mcpAccess }]]
				: [],
		);
	});

	it("reads the usable servers with the user's group access", async () => {
		mocks.listUsableMcpServers.mockResolvedValue([]);

		await createMcpServer('user-1', 'project-1', 'user', {
			enabled: true,
			subAgentModeEnabled: false,
			contextLayerModeEnabled: true,
		});

		expect(mocks.listUsableMcpServers).toHaveBeenCalledWith(
			expect.objectContaining({ path: '/project' }),
			mcpAccess,
		);
	});
});
