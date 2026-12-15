import { describe, expect, it } from 'vitest';
import type { ChatTask } from '@nao/shared/types';

import type { SidebarTask } from '@/lib/chat-tasks';
import {
	applyTaskAction,
	canSettleTask,
	EMPTY_TASK_SELECTION,
	findNextOpenTask,
	getSelectableChatIds,
	getSnoozeOptions,
	getVisibleTasks,
	groupTasksByStatus,
	toggleTaskSelection,
	toSidebarTask,
} from '@/lib/chat-tasks';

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

describe('canSettleTask', () => {
	it.each([
		['waiting', true],
		['snoozed', true],
		['working', false],
		['draft', false],
		['settled', false],
	] as const)('a %s task can be settled: %s', (status, expected) => {
		expect(canSettleTask({ ...TASK, status })).toBe(expected);
	});
});

describe('getSelectableChatIds', () => {
	it('keeps the settleable chats in sidebar order', () => {
		const groups = groupTasksByStatus([
			{ ...TASK, chatId: 'snoozed', status: 'snoozed' },
			{ ...TASK, chatId: 'settled', status: 'settled' },
			{ ...TASK, chatId: 'working', status: 'working' },
			{ ...TASK, chatId: 'draft', status: 'draft' },
			{ ...TASK, chatId: 'waiting', status: 'waiting' },
		]);

		expect(getSelectableChatIds(groups)).toEqual(['waiting', 'snoozed']);
	});
});

describe('toggleTaskSelection', () => {
	const chatIds = ['a', 'b', 'c', 'd', 'e'];
	const selectionOf = (selected: string[], anchorChatId: string | null) => ({
		chatIds: new Set(selected),
		anchorChatId,
	});

	it.each([
		['a click selects one chat', selectionOf([], null), 'c', false, ['c']],
		['a click unselects a selected chat', selectionOf(['b', 'c'], 'b'), 'c', false, ['b']],
		['a range click selects down from the last clicked chat', selectionOf(['b'], 'b'), 'd', true, ['b', 'c', 'd']],
		[
			'a range click selects up from the last clicked chat',
			selectionOf(['d'], 'd'),
			'a',
			true,
			['a', 'b', 'c', 'd'],
		],
		[
			'a range click on a selected chat unselects the range',
			selectionOf(['a', 'b', 'c', 'd'], 'a'),
			'c',
			true,
			['d'],
		],
		['a range click without a last clicked chat selects one chat', selectionOf([], null), 'c', true, ['c']],
		['a range click from a chat no longer listed selects one chat', selectionOf([], 'gone'), 'c', true, ['c']],
	])('%s', (_label, selection, chatId, extendRange, expected) => {
		const next = toggleTaskSelection(selection, chatIds, chatId, extendRange);

		expect([...next.chatIds].sort()).toEqual(expected);
		expect(next.anchorChatId).toBe(chatId);
	});

	it('leaves the previous selection untouched', () => {
		toggleTaskSelection(EMPTY_TASK_SELECTION, chatIds, 'a', false);

		expect(EMPTY_TASK_SELECTION.chatIds.size).toBe(0);
	});
});

describe('findNextOpenTask', () => {
	const tasks: SidebarTask[] = [
		{ ...TASK, chatId: 'working', status: 'working' },
		{ ...TASK, chatId: 'waiting-1', status: 'waiting' },
		{ ...TASK, chatId: 'settled', status: 'settled' },
		{ ...TASK, chatId: 'draft', status: 'draft' },
		{ ...TASK, chatId: 'snoozed', status: 'snoozed' },
		{ ...TASK, chatId: 'waiting-2', status: 'waiting' },
	];

	it.each([
		['the next waiting chat', 'waiting-1', 'waiting-2'],
		['a draft after the last waiting chat', 'waiting-2', 'draft'],
		['a running chat after the drafts', 'draft', 'working'],
		['the first open chat after the last one', 'working', 'waiting-1'],
		['the first open chat after a snoozed one', 'snoozed', 'waiting-1'],
	])('moves on to %s', (_label, settledChatId, expected) => {
		expect(findNextOpenTask(tasks, settledChatId)?.chatId).toBe(expected);
	});

	it('finds nothing when no other chat is open or running', () => {
		expect(findNextOpenTask([{ ...TASK, chatId: 'only' }], 'only')).toBeUndefined();
	});
});

describe('getVisibleTasks', () => {
	const tasks: SidebarTask[] = ['a', 'b', 'c'].map((chatId) => ({ ...TASK, chatId, status: 'settled' }));

	it.each([
		['a collapsed section keeps only the open chat', { isOpen: false, openChatId: 'b' }, ['b']],
		['a collapsed section hides the other chats', { isOpen: false, openChatId: 'other' }, []],
		['a capped section keeps the open chat past the cap', { isOpen: true, limit: 1, openChatId: 'c' }, ['a', 'c']],
		['a capped section stops at the cap', { isOpen: true, limit: 2, openChatId: 'a' }, ['a', 'b']],
		['an open section shows every chat', { isOpen: true }, ['a', 'b', 'c']],
	])('%s', (_label, options, expected) => {
		expect(getVisibleTasks(tasks, options).map((task) => task.chatId)).toEqual(expected);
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
