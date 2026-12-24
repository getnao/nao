import type { DBAutomation } from '../../db/abstractSchema';
import { hasNaoInternalMcpTools } from '../../services/nao-internal-mcp';
import { getTools } from '../tools';
import { ADMIN_TOOLS, adminAgent } from './admin';
import type { AgentProfile } from './types';

const AUTOMATION_STEP_BUDGET = 20;

/** Runs an automation prompt unattended and delivers the answer through the automation's integration tools. */
export function automationAgent(
	automation: Pick<DBAutomation, 'mcpEnabled' | 'mcpServers' | 'adminMode'>,
	integrationTools: Record<string, unknown>,
): AgentProfile {
	if (automation.adminMode) {
		return {
			...adminAgent,
			source: 'automation',
			tools: ({ agentSettings }) =>
				getTools(agentSettings, integrationTools, {
					builtinToolAllowlist: ADMIN_TOOLS,
					excludeFollowUps: true,
				}),
			supportsCustomCharts: false,
			maxSteps: AUTOMATION_STEP_BUDGET,
			usageCategory: 'automation',
		};
	}
	return {
		source: 'automation',
		mcpServers: automation.mcpServers,
		tools: ({ agentSettings, toolContext, webTools }) =>
			getTools(
				agentSettings,
				{ ...(webTools ?? {}), ...integrationTools },
				{
					mcpEnabled: automation.mcpEnabled,
					mcpServers: automation.mcpServers,
					mcpAccess: toolContext.mcpAccess,
					naoInternalMcp: hasNaoInternalMcpTools(toolContext),
					excludeFollowUps: true,
					semanticLayerMode: toolContext.semanticLayerMode,
					projectId: toolContext.projectId,
				},
			),
		supportsCustomCharts: false,
		maxSteps: AUTOMATION_STEP_BUDGET,
		usageCategory: 'automation',
	};
}
