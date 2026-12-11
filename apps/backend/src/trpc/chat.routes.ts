import type { StoryQueryResult } from '@nao/shared/story-app';
import {
	CHAT_FILTER_OPTIONS,
	CHAT_GROUP_BY_OPTIONS,
	CHAT_TASK_ACTIONS,
	type ChatTask,
	DOWNLOAD_FORMATS,
	type GroupedChatListResponse,
} from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as automationQueries from '../queries/automation.queries';
import type { SearchChatResult } from '../queries/chat.queries';
import * as chatQueries from '../queries/chat.queries';
import * as executeSqlQueries from '../queries/execute-sql.queries';
import * as projectQueries from '../queries/project.queries';
import { agentService } from '../services/agent';
import { agentStreamService } from '../services/agent-stream';
import { readProjectChartPluginSources } from '../services/chart-plugin';
import * as chatTaskService from '../services/chat-task.service';
import { posthog, PostHogEvent } from '../services/posthog';
import { getQueryRowsPage, type QueryRowsPage } from '../services/query-rows.service';
import type { ContextUsage, ForkMetadata, UIChat } from '../types/chat';
import { llmSelectedModelSchema } from '../types/llm';
import { logAnalyticsEvent } from '../utils/analytics-event';
import { canUserViewChatContent } from '../utils/chat-access';
import { getChatContextUsage } from '../utils/chat-context-usage';
import { buildChatDownloadResponse } from '../utils/chat-download';
import { toChatPreview } from '../utils/query-result-preview';
import { ownedResourceProcedure, protectedProcedure } from './trpc';

const chatOwnerProcedure = ownedResourceProcedure(chatQueries.getChatOwnerId, 'chat');
const MAX_QUERY_ROWS_PAGE_SIZE = 1000;
const CANCEL_WAIT_MS = 10_000;

export const chatRoutes = {
	get: protectedProcedure.input(z.object({ chatId: z.string() })).query(async ({ input, ctx }): Promise<UIChat> => {
		const [chat, userId] = await chatQueries.getChat(input.chatId, {
			includeFeedback: true,
			queryResultPreviews: true,
		});
		if (!chat) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
		}
		if (userId !== ctx.user.id || (chat.projectId && (await projectQueries.isProjectDeactivated(chat.projectId)))) {
			throw new TRPCError({ code: 'FORBIDDEN', message: `You are not authorized to access this chat.` });
		}

		if (chat.projectId) {
			logAnalyticsEvent({
				projectId: chat.projectId,
				type: 'page_view',
				assetType: 'chat',
				actorUserId: ctx.user.id,
				chatId: input.chatId,
			});
		}

		return {
			...toChatPreview(chat),
			automationRun: (await automationQueries.getAutomationRunByChatId(input.chatId)) ?? undefined,
		};
	}),

	getQueryRows: protectedProcedure
		.input(
			z.object({
				chatId: z.string(),
				toolCallId: z.string(),
				queryId: z.string(),
				offset: z.number().int().min(0).default(0),
				limit: z.number().int().positive().max(MAX_QUERY_ROWS_PAGE_SIZE).optional(),
				sort: z.object({ column: z.string(), direction: z.enum(['asc', 'desc']) }).optional(),
			}),
		)
		.query(async ({ input, ctx }): Promise<QueryRowsPage> => {
			await assertChatContentVisible(input.chatId, ctx.user.id);
			const page = await getQueryRowsPage(input);
			if (!page) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Query ${input.queryId} not found.` });
			}
			return page;
		}),

	/** The rows an HTML asset of the chat reads with `nao.query()`. */
	getQueryData: protectedProcedure
		.input(z.object({ chatId: z.string(), queryId: z.string() }))
		.query(async ({ input, ctx }): Promise<StoryQueryResult> => {
			await assertChatContentVisible(input.chatId, ctx.user.id);
			const stored = await executeSqlQueries.getLatestSqlQueryDataByIds(input.chatId, new Set([input.queryId]));
			const result = stored[input.queryId];
			if (!result) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Query ${input.queryId} not found in this chat.` });
			}
			return result;
		}),

	/** The project's chart plugins, which an HTML asset of the chat draws with. */
	getChartPlugins: protectedProcedure
		.input(z.object({ chatId: z.string() }))
		.query(async ({ input, ctx }) =>
			readProjectChartPluginSources(await assertChatContentVisible(input.chatId, ctx.user.id)),
		),

	download: chatOwnerProcedure
		.input(
			z.object({
				chatId: z.string(),
				format: z.enum(DOWNLOAD_FORMATS).default('pdf'),
				includeErrors: z.boolean().default(false),
				includeSql: z.boolean().default(true),
				includeCode: z.boolean().default(true),
			}),
		)
		.query(async ({ input, ctx }) => {
			const [chat] = await chatQueries.getChat(input.chatId);
			if (!chat) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}

			const displaySettings = chat.projectId ? await projectQueries.getDisplaySettings(chat.projectId) : null;

			const response = await buildChatDownloadResponse({
				chatId: chat.id,
				title: chat.title,
				createdAt: chat.createdAt,
				updatedAt: chat.updatedAt,
				messages: chat.messages,
				format: input.format,
				includeErrors: input.includeErrors,
				includeSql: input.includeSql,
				includeCode: input.includeCode,
				dateFormat: displaySettings?.dateFormat,
			});

			if (chat.projectId) {
				logAnalyticsEvent({
					projectId: chat.projectId,
					type: 'download',
					assetType: 'chat',
					actorUserId: ctx.user.id,
					chatId: chat.id,
					metadata: { type: 'download', format: input.format, title: chat.title },
				});
			}

			return response;
		}),

	listGrouped: protectedProcedure
		.input(
			z.object({
				groupBy: z.enum(CHAT_GROUP_BY_OPTIONS).default('none'),
				filters: z.array(z.enum(CHAT_FILTER_OPTIONS)).default(['all']),
			}),
		)
		.query(async ({ input, ctx }): Promise<GroupedChatListResponse> => {
			return chatQueries.listGroupedChats(ctx.user.id, input.groupBy, input.filters);
		}),

	listTasks: protectedProcedure.query(({ ctx }): Promise<ChatTask[]> => chatTaskService.listChatTasks(ctx.user.id)),

	updateTask: protectedProcedure
		.input(
			z
				.object({
					chatId: z.string(),
					action: z.enum(CHAT_TASK_ACTIONS),
					snoozeUntil: z.number().int().positive().optional(),
				})
				.refine((input) => input.action !== 'snooze' || input.snoozeUntil !== undefined, {
					message: 'A snooze needs the time it ends.',
					path: ['snoozeUntil'],
				}),
		)
		.mutation(async ({ input, ctx }): Promise<void> => {
			const projectId = await chatQueries.getActiveChatProjectId(input.chatId);
			if (!projectId || !(await canUserViewChatContent(input.chatId, projectId, ctx.user.id))) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}
			const snoozeUntil = input.snoozeUntil === undefined ? undefined : new Date(input.snoozeUntil);
			await chatTaskService.updateChatTask(ctx.user.id, input.chatId, input.action, snoozeUntil);
		}),

	search: protectedProcedure
		.input(z.object({ query: z.string().min(1).max(255), limit: z.number().min(1).max(50).optional() }))
		.query(async ({ input, ctx }): Promise<SearchChatResult[]> => {
			return chatQueries.searchUserChats(ctx.user.id, input.query, input.limit);
		}),

	delete: chatOwnerProcedure
		.input(z.object({ chatId: z.string() }))
		.mutation(async ({ input, ctx }): Promise<void> => {
			const { projectId } = await chatQueries.softDeleteChat(input.chatId);
			posthog.capture(ctx.user.id, PostHogEvent.ChatDeleted, { project_id: projectId, chat_id: input.chatId });
		}),

	listRunning: protectedProcedure.query(
		({ ctx }): Promise<string[]> => agentStreamService.listRunningChatIds(ctx.user.id),
	),

	stop: protectedProcedure.input(z.object({ chatId: z.string() })).mutation(async ({ input, ctx }): Promise<void> => {
		const agent = agentService.get(input.chatId);
		if (agent && !agent.checkIsUserOwner(ctx.user.id)) {
			throw new TRPCError({ code: 'FORBIDDEN', message: 'You are not allowed to stop this agent.' });
		}
		if (agent) {
			agent.stop();
		} else if (!(await stopAgentOnAnotherInstance(input.chatId, ctx.user.id))) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `Agent with id ${input.chatId} not found.` });
		}

		const projectId = await chatQueries.getChatProjectId(input.chatId);
		posthog.capture(ctx.user.id, PostHogEvent.AgentStopped, { project_id: projectId, chat_id: input.chatId });
	}),

	steer: protectedProcedure
		.input(z.object({ chatId: z.string(), id: z.string(), text: z.string().trim().min(1) }))
		.mutation(({ input, ctx }): { accepted: boolean } => {
			const agent = agentService.get(input.chatId);
			if (!agent?.checkIsUserOwner(ctx.user.id)) {
				return { accepted: false };
			}
			return { accepted: agent.steer({ id: input.id, text: input.text }) };
		}),

	cancel: chatOwnerProcedure.input(z.object({ chatId: z.string() })).mutation(
		async ({
			input,
			ctx,
		}): Promise<{
			outcome: 'deleted' | 'kept';
			chatDeleted: boolean;
		}> => {
			const agent = agentService.get(input.chatId);
			if (agent) {
				agent.stop();
				posthog.capture(ctx.user.id, PostHogEvent.AgentStopped, {
					project_id: agent.chat.projectId,
					chat_id: input.chatId,
				});
				await Promise.race([agent.waitUntilFinished(), delay(CANCEL_WAIT_MS)]);
			} else if (await agentStreamService.requestStopElsewhere(input.chatId)) {
				await agentStreamService.waitUntilEndedElsewhere(input.chatId, CANCEL_WAIT_MS);
			}

			return chatQueries.deleteLastEmptyTurn(input.chatId);
		},
	),

	rename: chatOwnerProcedure
		.input(z.object({ chatId: z.string(), title: z.string().min(1).max(255) }))
		.mutation(async ({ input, ctx }): Promise<void> => {
			const { projectId } = await chatQueries.renameChat(input.chatId, input.title);
			posthog.capture(ctx.user.id, PostHogEvent.ChatRenamed, { project_id: projectId, chat_id: input.chatId });
		}),

	deleteAllNonStarred: protectedProcedure.mutation(async ({ ctx }): Promise<{ count: number }> => {
		const { count } = await chatQueries.softDeleteNonStarredChats(ctx.user.id);
		posthog.capture(ctx.user.id, PostHogEvent.AllNonStarredChatsDeleted, { deleted_count: count });
		return { count };
	}),

	toggleStarred: chatOwnerProcedure
		.input(z.object({ chatId: z.string(), isStarred: z.boolean() }))
		.mutation(async ({ input }): Promise<void> => {
			await chatQueries.toggleStarred(input.chatId, input.isStarred);
		}),

	switchMessageVersion: chatOwnerProcedure
		.input(z.object({ chatId: z.string(), messageId: z.string() }))
		.mutation(async ({ input }): Promise<void> => {
			await chatQueries.switchMessageVersion(input.chatId, input.messageId);
		}),

	getForkMetadata: chatOwnerProcedure
		.input(z.object({ chatId: z.string() }))
		.query(async ({ input }): Promise<ForkMetadata | null> => {
			return chatQueries.getForkMetadata(input.chatId);
		}),

	getContextUsage: chatOwnerProcedure
		.input(
			z.object({
				chatId: z.string(),
				model: llmSelectedModelSchema.optional(),
			}),
		)
		.query(async ({ input, ctx }): Promise<ContextUsage> => {
			const usage = await getChatContextUsage({
				chatId: input.chatId,
				userId: ctx.user.id,
				model: input.model,
			});
			if (!usage) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}
			return usage;
		}),
};

async function stopAgentOnAnotherInstance(chatId: string, userId: string): Promise<boolean> {
	if ((await chatQueries.getChatOwnerId(chatId)) !== userId) {
		return false;
	}
	return agentStreamService.requestStopElsewhere(chatId);
}

const delay = (milliseconds: number): Promise<void> =>
	new Promise((resolve) => {
		setTimeout(resolve, milliseconds);
	});

async function assertChatContentVisible(chatId: string, userId: string): Promise<string> {
	const projectId = await chatQueries.getActiveChatProjectId(chatId);
	if (!projectId || !(await canUserViewChatContent(chatId, projectId, userId))) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${chatId} not found.` });
	}
	return projectId;
}
