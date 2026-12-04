import { markSupersededExecuteSqlParts } from '@nao/shared/execute-sql-parts';
import { type LlmSelectedModel } from '@nao/shared/types';
import { convertToModelMessages, type ModelMessage, type Tool } from 'ai';

import { getTools } from '../agents/tools';
import { SystemPrompt } from '../components/ai';
import { renderToMarkdown } from '../lib/markdown';
import * as chatQueries from '../queries/chat.queries';
import * as projectQueries from '../queries/project.queries';
import { appendChatArtifacts, collapseStoryToolOutputs, safeGetChatArtifacts } from '../services/chat-artifacts';
import { compactionService } from '../services/compaction';
import { memoryService } from '../services/memory';
import { resolveSemanticLayerMode } from '../services/semantic-layer.service';
import { tokenCounter } from '../services/token-counter';
import { resolveAvailableUserGroupAccess } from '../services/user-group-availability.service';
import type { ContextUsage, UIMessage } from '../types/chat';
import { getConversationCost } from './conversation-cost';
import { resolveContextWindow } from './llm';

export async function getChatContextUsage(opts: {
	chatId: string;
	userId: string;
	model?: LlmSelectedModel;
	projectId?: string;
	showCostWithoutWarning?: boolean;
}): Promise<ContextUsage | null> {
	const projectId = opts.projectId ?? (await chatQueries.getChatProjectId(opts.chatId));
	if (!projectId) {
		return null;
	}
	const [project, agentSettings, userGroupAccess] = await Promise.all([
		projectQueries.getProjectById(projectId),
		projectQueries.getAgentSettings(projectId),
		resolveAvailableUserGroupAccess(projectId, opts.userId),
	]);
	const semanticLayerMode = project?.path
		? resolveSemanticLayerMode(project.path, agentSettings, userGroupAccess.semanticLayerModeOverride)
		: null;
	const tools = getTools(agentSettings, undefined, { semanticLayerMode });
	const [messages, toolTokens, contextWindow, cost] = await Promise.all([
		buildChatModelMessages({ ...opts, projectId, tools }),
		tokenCounter.estimateTools(tools),
		opts.model ? resolveContextWindow(projectId, opts.model) : null,
		getConversationCost({
			projectId,
			chatId: opts.chatId,
			warningUsd: agentSettings?.conversationCost?.warningUsd,
			showWithoutWarning: opts.showCostWithoutWarning,
		}),
	]);
	const systemMessage = messages.slice(0, 1);
	return {
		tokensUsed: tokenCounter.estimateMessages(messages) + toolTokens,
		baseTokens: tokenCounter.estimateMessages(systemMessage) + toolTokens,
		contextWindow,
		cost,
	};
}

async function buildChatModelMessages(opts: {
	chatId: string;
	userId: string;
	projectId: string;
	tools: Record<string, Tool>;
}): Promise<ModelMessage[]> {
	const uiMessages = markSupersededExecuteSqlParts(
		await chatQueries.getChatMessages(opts.chatId, { queryResultPreviews: true }),
	);
	const [memories, artifacts] = await Promise.all([
		memoryService.safeGetUserMemories(opts.userId, opts.projectId, opts.chatId),
		safeGetChatArtifacts(opts.chatId, uiMessages, opts.projectId),
	]);
	const uiMessagesWithCollapsedStories = artifacts ? collapseStoryToolOutputs(uiMessages, artifacts) : uiMessages;
	const uiMessagesWithCompaction = compactionService.useLastCompaction(uiMessagesWithCollapsedStories);
	const uiMessagesWithArtifacts = artifacts
		? appendChatArtifacts(uiMessagesWithCompaction, artifacts)
		: uiMessagesWithCompaction;
	const systemPrompt = renderToMarkdown(SystemPrompt({ memories }));
	const systemMessage: Omit<UIMessage, 'id'> = {
		role: 'system',
		parts: [{ type: 'text', text: systemPrompt }],
	};
	return convertToModelMessages<UIMessage>([systemMessage, ...uiMessagesWithArtifacts], { tools: opts.tools });
}
