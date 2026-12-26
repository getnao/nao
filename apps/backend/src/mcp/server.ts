import { McpServer } from '@modelcontextprotocol/server';

import { MCP_SERVER_URL } from '../env';
import { getCustomBoundaries, getProjectById } from '../queries/project.queries';
import { resolveSemanticLayerMode } from '../services/semantic-layer.service';
import { isCustomStoriesEnabled } from '../services/story-mount';
import { resolveAvailableUserGroupAccess } from '../services/user-group-availability.service';
import type { McpEndpointSettings, McpUserRole } from '../types/mcp-endpoint';
import { extractConfiguredDatabases } from '../utils/nao-config';
import { CHART_DATA_MODE_SERVER_INSTRUCTIONS } from './chart-data-mode';
import { registerNaoMcpApps } from './embed/ui-resources';
import { registerAssetTools } from './tools/asset-tools';
import { registerAutomationTools } from './tools/automations';
import { registerContextAdminTools } from './tools/context-admin-tools';
import { registerContextLayerTools } from './tools/context-layer';
import { registerMemberBudgetTools } from './tools/member-budget';
import { registerPersonalSkillTools } from './tools/personal-skills';
import { listUsableMcpServers, registerProjectMcpServerTools } from './tools/project-mcp-servers';
import { attachProjectSkills, registerProjectSkillTools } from './tools/project-skills';
import { registerStoryMonitoringTools } from './tools/story-monitoring';
import { registerSubAgentTools } from './tools/sub-agent';

/** What the MCP request asks for, on top of the project's endpoint settings. */
export interface McpRequestOptions {
	chartDataMode?: boolean;
	clientSupportsSkills?: boolean;
	/** The URL the client added as its connector, which Claude derives the app sandbox host from. */
	connectorUrl?: string;
}

export async function createMcpServer(
	userId: string,
	projectId: string,
	role: McpUserRole,
	settings: McpEndpointSettings,
	{ chartDataMode = false, clientSupportsSkills = false, connectorUrl = MCP_SERVER_URL }: McpRequestOptions = {},
): Promise<McpServer> {
	const server = new McpServer(
		{ name: 'nao', version: '0.1.0' },
		{
			capabilities: { tools: { listChanged: false }, resources: { listChanged: false } },
			instructions: chartDataMode ? DATA_MODE_SERVER_INSTRUCTIONS : BASE_SERVER_INSTRUCTIONS,
		},
	);
	const userGroupAccess = await resolveAvailableUserGroupAccess(projectId, userId);
	const storyCreationEnabled = userGroupAccess.features.includes('storyCreation');
	const customStoryCreationEnabled =
		storyCreationEnabled && isCustomStoriesEnabled() && userGroupAccess.features.includes('customStoryCreation');
	const ctx = { userId, projectId, role, settings, chartDataMode, storyCreationEnabled, customStoryCreationEnabled };

	if (settings.subAgentModeEnabled) {
		await registerSubAgentTools(server, ctx);
	}
	if (settings.contextLayerModeEnabled) {
		const project = await getProjectById(projectId);
		const configuredDatabases = project?.path ? extractConfiguredDatabases(project.path) : [];
		const semanticLayerMode = project?.path
			? resolveSemanticLayerMode(project.path, project.agentSettings, userGroupAccess.semanticLayerModeOverride)
			: null;
		registerContextLayerTools(server, ctx, configuredDatabases, semanticLayerMode);
		const mcpServers = project ? await listUsableMcpServers(project, userGroupAccess.mcpAccess) : [];
		if (mcpServers.length > 0) {
			registerProjectMcpServerTools(server, ctx, { servers: mcpServers, access: userGroupAccess.mcpAccess });
		}
		attachProjectSkills(server, ctx);
		if (!clientSupportsSkills) {
			registerProjectSkillTools(server, ctx);
		}
	}

	if (settings.subAgentModeEnabled || settings.contextLayerModeEnabled) {
		const customBoundaries = await getCustomBoundaries(projectId);
		registerAssetTools(server, ctx, customBoundaries);
	}

	registerContextAdminTools(server, ctx);
	registerStoryMonitoringTools(server, ctx);
	registerAutomationTools(server, ctx);
	await registerMemberBudgetTools(server, ctx);
	await registerPersonalSkillTools(server, ctx);
	registerNaoMcpApps(server, connectorUrl);

	return server;
}

const BASE_SERVER_INSTRUCTIONS =
	'nao answers analytics questions backed by SQL queries on the connected data sources. ' +
	'Default to `ask_nao` for analytics questions; prefer showing results as charts over text tables when the data suits it.';

const DATA_MODE_SERVER_INSTRUCTIONS = BASE_SERVER_INSTRUCTIONS + CHART_DATA_MODE_SERVER_INSTRUCTIONS;
