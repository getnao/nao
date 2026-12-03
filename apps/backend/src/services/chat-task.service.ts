import type { ChatTask, ChatTaskAction, GroupedChatItem } from '@nao/shared/types';

import * as automationQueries from '../queries/automation.queries';
import * as chatQueries from '../queries/chat.queries';
import type { ChatTaskState } from '../queries/chat-task-state.queries';
import * as chatTaskStateQueries from '../queries/chat-task-state.queries';
import type { AutomationIntegrationResult, AutomationRunStatus } from '../types/automation';
import { isRecentActivity, resolveChatTaskStatus } from '../utils/chat-task-status';
import { agentStreamService } from './agent-stream';

const AUTOMATION_RUN_WINDOW_MS = 14 * 24 * 60 * 60 * 1000;
const AUTOMATION_RUN_LIMIT = 50;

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
			new Date(now - AUTOMATION_RUN_WINDOW_MS),
			AUTOMATION_RUN_LIMIT,
		),
	]);
	const runningIds = new Set(runningChatIds);
	const [lastMessageTimes, shareTimes] = await Promise.all([
		chatTaskStateQueries.listLastMessageTimes(chats.map((chat) => chat.id)),
		chatTaskStateQueries.listShareTimes(chats.flatMap((chat) => (chat.shareId ? [chat.shareId] : []))),
	]);

	const chatTasks = chats.map((chat) => {
		const activityAt = Math.max(
			lastMessageTimes.get(chat.id) ?? chat.createdAt,
			chat.shareId ? (shareTimes.get(chat.shareId) ?? 0) : 0,
		);
		return buildTask(
			toChatTaskBase(chat, activityAt),
			{
				isRunning: chat.kind === 'own' && runningIds.has(chat.id),
				needsAttention: !chat.isSystemRun && isRecentActivity(activityAt, now),
			},
			states.get(chat.id),
			now,
		);
	});
	const runTasks = runs.flatMap((run) =>
		run.chatId ? [buildRunTask(run, run.chatId, states.get(run.chatId), now)] : [],
	);

	return [...chatTasks, ...runTasks].sort((a, b) => b.activityAt - a.activityAt);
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

/** System runs, such as context recommendations, settle on their own like automation runs. */
const SYSTEM_RUN_PLATFORMS = new Set(['Context recommendations']);

async function listChatsOfUser(userId: string): Promise<(GroupedChatItem & { isSystemRun: boolean })[]> {
	const { groups } = await chatQueries.listGroupedChats(userId, 'sourcePlatform', ['mine', 'shared_with_me']);
	return groups.flatMap((group) =>
		group.chats.map((chat) => ({ ...chat, isSystemRun: SYSTEM_RUN_PLATFORMS.has(group.label ?? '') })),
	);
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
