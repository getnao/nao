import type { ChatTask, ChatTaskAction, GroupedChatItem } from '@nao/shared/types';

import * as automationQueries from '../queries/automation.queries';
import * as chatQueries from '../queries/chat.queries';
import type { ChatTaskState } from '../queries/chat-task-state.queries';
import * as chatTaskStateQueries from '../queries/chat-task-state.queries';
import * as contextRecommendationQueries from '../queries/context-recommendation.queries';
import type { AutomationIntegrationResult, AutomationRunStatus } from '../types/automation';
import type { ContextRecommendationRunStatus } from '../types/context-recommendation';
import { isRecentActivity, resolveChatTaskStatus } from '../utils/chat-task-status';
import { agentStreamService } from './agent-stream';

const RUN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const AUTOMATION_RUN_QUERY_LIMIT = 500;
const SETTLED_RUN_LIMIT = 50;

type TaskBase = Omit<ChatTask, 'status' | 'snoozedUntil'>;
type TaskSignals = { isRunning: boolean; needsAttention: boolean };

interface AutomationRunRow {
	chatId: string | null;
	status: AutomationRunStatus;
	integrationResults: AutomationIntegrationResult[];
	startedAt: Date;
	completedAt: Date | null;
	automationTitle: string;
}

export async function listChatTasks(userId: string, now = Date.now()): Promise<ChatTask[]> {
	const [states, runningChatIds, chats, runs] = await Promise.all([
		chatTaskStateQueries.listChatTaskStates(userId),
		agentStreamService.listRunningChatIds(userId),
		listChatsOfUser(userId),
		automationQueries.listRecentAutomationRunsOfUser(
			userId,
			new Date(now - RUN_WINDOW_MS),
			AUTOMATION_RUN_QUERY_LIMIT,
		),
	]);
	const runningIds = new Set(runningChatIds);
	const chatIds = chats.map((chat) => chat.id);
	const [lastMessageTimes, shareTimes, recommendationRunStatuses] = await Promise.all([
		chatTaskStateQueries.listLastMessageTimes(chatIds),
		chatTaskStateQueries.listShareTimes(chats.flatMap((chat) => (chat.shareId ? [chat.shareId] : []))),
		contextRecommendationQueries.listRecommendationRunStatusesByChatId(chatIds),
	]);

	const chatTasks = chats.map((chat) => {
		const activityAt = Math.max(
			lastMessageTimes.get(chat.id) ?? chat.createdAt,
			chat.shareId ? (shareTimes.get(chat.shareId) ?? 0) : 0,
		);
		return buildTask(
			toChatTaskBase(chat, activityAt),
			toChatSignals(chat, activityAt, runningIds, recommendationRunStatuses.get(chat.id), now),
			states.get(chat.id),
			now,
		);
	});
	const runTasks = runs.flatMap((run) =>
		run.chatId ? [buildRunTask(run, run.chatId, states.get(run.chatId), now)] : [],
	);

	return [...chatTasks, ...capSettledRuns(runTasks)].sort((a, b) => b.activityAt - a.activityAt);
}

export async function updateChatTask(
	userId: string,
	chatId: string,
	action: ChatTaskAction,
	snoozeUntil?: Date,
): Promise<void> {
	const now = new Date();
	const states: Record<ChatTaskAction, { settledAt: Date | null; snoozedUntil: Date | null }> = {
		settle: { settledAt: now, snoozedUntil: null },
		snooze: { settledAt: null, snoozedUntil: snoozeUntil ?? now },
		wake: { settledAt: null, snoozedUntil: now },
	};
	await chatTaskStateQueries.saveChatTaskState(userId, chatId, states[action]);
}

async function listChatsOfUser(userId: string): Promise<GroupedChatItem[]> {
	const { groups } = await chatQueries.listGroupedChats(userId, 'ownership', ['all']);
	return groups.flatMap((group) => group.chats);
}

/** A context recommendation run settles on its own like an automation run, unless it failed within the run window. */
function toChatSignals(
	chat: GroupedChatItem,
	activityAt: number,
	runningIds: Set<string>,
	recommendationRunStatus: ContextRecommendationRunStatus | undefined,
	now: number,
): TaskSignals {
	const isAgentRunning = chat.kind === 'own' && runningIds.has(chat.id);
	if (recommendationRunStatus) {
		return {
			isRunning: isAgentRunning || recommendationRunStatus === 'running',
			needsAttention: recommendationRunStatus === 'failed' && now - activityAt < RUN_WINDOW_MS,
		};
	}
	return { isRunning: isAgentRunning, needsAttention: isRecentActivity(activityAt, now) };
}

/** Every run that needs the user stays, while settled runs keep only the newest few. */
function capSettledRuns(runTasks: ChatTask[]): ChatTask[] {
	let settledCount = 0;
	return runTasks.filter((task) => task.status !== 'settled' || ++settledCount <= SETTLED_RUN_LIMIT);
}

function toChatTaskBase(chat: GroupedChatItem, activityAt: number): TaskBase {
	const isShared = chat.kind === 'shared';
	return {
		chatId: chat.id,
		title: chat.title,
		source: isShared ? 'shared' : 'chat',
		detail: isShared ? `Shared by ${chat.ownerName}` : null,
		activityAt,
		shareId: chat.shareId,
		isOnboarding: chat.isOnboarding,
	};
}

/** A run settles on its own unless it failed or could not deliver its result. */
function buildRunTask(run: AutomationRunRow, chatId: string, state: ChatTaskState | undefined, now: number) {
	const failedDelivery = run.integrationResults.some((result) => !result.ok);
	const failed = run.status === 'failed';
	return buildTask(
		{
			chatId,
			title: run.automationTitle,
			source: 'automation',
			detail: failed ? 'Run failed' : failedDelivery ? 'Delivery failed' : null,
			activityAt: (run.completedAt ?? run.startedAt).getTime(),
			isOnboarding: false,
		},
		{ isRunning: run.status === 'running', needsAttention: failed || failedDelivery },
		state,
		now,
	);
}

function buildTask(base: TaskBase, signals: TaskSignals, state: ChatTaskState | undefined, now: number): ChatTask {
	const snoozedUntil = state?.snoozedUntil ?? null;
	const status = resolveChatTaskStatus(
		{ ...signals, activityAt: base.activityAt, settledAt: state?.settledAt ?? null, snoozedUntil },
		now,
	);
	return { ...base, status, snoozedUntil: status === 'snoozed' ? snoozedUntil : null };
}
