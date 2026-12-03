import { describe, expect, it } from 'vitest';
import type { ChatTask } from '@nao/shared/types';

import { applyTaskAction, getSnoozeOptions, groupTasksByStatus, toSidebarTask } from '@/lib/chat-tasks';

const TASK: ChatTask = {
	chatId: 'chat-1',
	title: 'Revenue by region',
	source: 'chat',
	status: 'waiting',
	detail: null,
	activityAt: 0,
	snoozedUntil: null,
	isOnboarding: false,
};

describe('toSidebarTask', () => {
	it.each([
		['a live run works', { status: 'settled' }, true, false, 'working'],
		['an unsent prompt is a draft', { status: 'settled' }, false, true, 'draft'],
		['a snoozed draft stays snoozed', { status: 'snoozed' }, false, true, 'snoozed'],
		['the server status stays otherwise', { status: 'waiting' }, false, false, 'waiting'],
	] as const)('%s', (_label, overrides, isRunning, hasDraft, expected) => {
		expect(toSidebarTask({ ...TASK, ...overrides }, isRunning, hasDraft).status).toBe(expected);
	});
});

describe('applyTaskAction', () => {
	it.each([
		['settle', undefined, 'settled', null],
		['snooze', 5000, 'snoozed', 5000],
		['wake', undefined, 'waiting', null],
	] as const)('%s moves the task to %s', (action, snoozeUntil, status, snoozedUntil) => {
		expect(applyTaskAction({ ...TASK, status: 'settled' }, action, snoozeUntil)).toMatchObject({
			status,
			snoozedUntil,
		});
	});

	it('leaves a working task alone', () => {
		expect(applyTaskAction({ ...TASK, status: 'working' }, 'settle').status).toBe('working');
	});
});

describe('groupTasksByStatus', () => {
	it('puts each task in the section of its status', () => {
		const groups = groupTasksByStatus([
			{ ...TASK, chatId: 'a', status: 'draft' },
			{ ...TASK, chatId: 'b', status: 'settled' },
		]);

		expect(groups.draft.map((task) => task.chatId)).toEqual(['a']);
		expect(groups.settled.map((task) => task.chatId)).toEqual(['b']);
		expect(groups.waiting).toEqual([]);
	});
});

describe('getSnoozeOptions', () => {
	it('snoozes until tomorrow morning and next Monday morning', () => {
		const wednesdayEvening = new Date(2026, 11, 2, 18, 30);

		const [hour, tomorrow, nextWeek] = getSnoozeOptions(wednesdayEvening);

		expect(hour.until - wednesdayEvening.getTime()).toBe(60 * 60 * 1000);
		expect(new Date(tomorrow.until)).toEqual(new Date(2026, 11, 3, 9));
		expect(new Date(nextWeek.until)).toEqual(new Date(2026, 11, 7, 9));
	});
});
