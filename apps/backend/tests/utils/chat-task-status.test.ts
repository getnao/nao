import { describe, expect, it } from 'vitest';

import { CHAT_TASK_AUTO_SETTLE_MS, isRecentActivity, resolveChatTaskStatus } from '../../src/utils/chat-task-status';

const NOW = 1_000_000_000;
const UNTOUCHED = {
	isRunning: false,
	needsAttention: true,
	activityAt: NOW - 1000,
	settledAt: null,
	snoozedUntil: null,
};

describe('resolveChatTaskStatus', () => {
	it.each([
		['a running agent works, even when settled', { isRunning: true, settledAt: NOW }, 'working'],
		['an untouched task that needs attention waits', {}, 'waiting'],
		['an untouched task without attention settles', { needsAttention: false }, 'settled'],
		['a settle holds while nothing happens', { settledAt: NOW - 500 }, 'settled'],
		['new activity reopens a settled task', { settledAt: NOW - 2000 }, 'waiting'],
		['a snooze hides the task until it ends', { snoozedUntil: NOW + 1000 }, 'snoozed'],
		['a past snooze wakes up as waiting', { snoozedUntil: NOW - 1, needsAttention: false }, 'waiting'],
	] as const)('%s', (_label, overrides, expected) => {
		expect(resolveChatTaskStatus({ ...UNTOUCHED, ...overrides }, NOW)).toBe(expected);
	});
});

describe('isRecentActivity', () => {
	it.each([
		[NOW - 1000, true],
		[NOW - CHAT_TASK_AUTO_SETTLE_MS, false],
	])('activity at %i is recent: %s', (activityAt, expected) => {
		expect(isRecentActivity(activityAt, NOW)).toBe(expected);
	});
});
