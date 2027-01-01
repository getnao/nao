import type { ChatTask } from '@nao/shared/types';

/** Untouched chats and shares stay waiting this long after their last activity, then settle on their own. */
export const CHAT_TASK_AUTO_SETTLE_MS = 3 * 24 * 60 * 60 * 1000;

export interface ChatTaskSignals {
	isRunning: boolean;
	needsAttention: boolean;
	activityAt: number;
	settledAt: number | null;
	snoozedUntil: number | null;
}

/**
 * A settle holds until new activity, a snooze hides the task until it wakes up as waiting,
 * and an untouched task falls back to whether it needs the user's attention.
 */
export function resolveChatTaskStatus(signals: ChatTaskSignals, now: number): ChatTask['status'] {
	if (signals.isRunning) {
		return 'working';
	}
	if (signals.settledAt !== null && signals.settledAt >= signals.activityAt) {
		return 'settled';
	}
	if (signals.snoozedUntil !== null) {
		return signals.snoozedUntil > now ? 'snoozed' : 'waiting';
	}
	return signals.needsAttention ? 'waiting' : 'settled';
}

export function isRecentActivity(activityAt: number, now: number): boolean {
	return now - activityAt < CHAT_TASK_AUTO_SETTLE_MS;
}
