import { hasNaoInternalMcpTools } from '../../services/nao-internal-mcp';
import { customStoryAuthoringError } from '../../services/story-mount';
import { getTools } from '../tools';
import type { AgentProfile } from './types';

const STORY_AUTO_FIX_STEP_BUDGET = 30;

/** Fixes a story whose scheduled refresh failed, unattended, in the story's own chat. */
export const storyAutoFixAgent: AgentProfile = {
	source: 'storyAutoFix',
	tools: ({ agentSettings, toolContext, webTools }) =>
		getTools(agentSettings, webTools ?? {}, {
			mcpAccess: toolContext.mcpAccess,
			naoInternalMcp: hasNaoInternalMcpTools(toolContext),
			excludeFollowUps: true,
			semanticLayerMode: toolContext.semanticLayerMode,
			customStoryAuthoring: customStoryAuthoringError(toolContext.userGroupFeatures) === null,
		}),
	maxSteps: STORY_AUTO_FIX_STEP_BUDGET,
	usageCategory: 'story',
};
