import type { ChatTask, ChatTaskAction, ChatTaskStatus } from '@nao/shared/types';

export type SidebarTask = Omit<ChatTask, 'status'> & { status: ChatTaskStatus };

export type TaskSectionConfig = { status: ChatTaskStatus; label?: string };

/** What needs the user sits at the top of the sidebar, waiting chats first and without a header. */
export const TOP_TASK_SECTIONS: TaskSectionConfig[] = [{ status: 'waiting' }, { status: 'draft', label: 'Drafts' }];

/** What runs or rests without the user sticks to the bottom of the sidebar. */
export const BOTTOM_TASK_SECTIONS: TaskSectionConfig[] = [
	{ status: 'working', label: 'Working' },
	{ status: 'snoozed', label: 'Snoozed' },
	{ status: 'settled', label: 'Settled' },
];

const HOUR_MS = 60 * 60 * 1000;
const MORNING_HOUR = 9;

/** The server status, overridden by what only this browser knows: a live agent run and an unsent prompt. */
export function toSidebarTask(task: ChatTask, isRunning: boolean, hasDraft: boolean): SidebarTask {
	if (isRunning) {
		return { ...task, status: 'working' };
	}
	if (hasDraft && task.status !== 'snoozed' && task.status !== 'working') {
		return { ...task, status: 'draft' };
	}
	return task;
}

export function groupTasksByStatus(tasks: SidebarTask[]): Record<ChatTaskStatus, SidebarTask[]> {
	const groups: Record<ChatTaskStatus, SidebarTask[]> = {
		working: [],
		waiting: [],
		draft: [],
		snoozed: [],
		settled: [],
	};
	tasks.forEach((task) => groups[task.status].push(task));
	return groups;
}

export function getSnoozeOptions(now: Date): { label: string; until: number }[] {
	return [
		{ label: 'For an hour', until: now.getTime() + HOUR_MS },
		{ label: 'Until tomorrow', until: atMorning(now, 1) },
		{ label: 'Until next week', until: atMorning(now, daysUntilNextMonday(now)) },
	];
}

/** The status a task takes right after an action, shown before the server answers. */
export function applyTaskAction(task: ChatTask, action: ChatTaskAction, snoozeUntil?: number): ChatTask {
	if (task.status === 'working') {
		return task;
	}
	if (action === 'settle') {
		return { ...task, status: 'settled', snoozedUntil: null };
	}
	if (action === 'snooze' && snoozeUntil) {
		return { ...task, status: 'snoozed', snoozedUntil: snoozeUntil };
	}
	return { ...task, status: 'waiting', snoozedUntil: null };
}

export function formatSnoozedUntil(until: number, now: Date): string {
	const date = new Date(until);
	const time = date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
	if (date.toDateString() === now.toDateString()) {
		return time;
	}
	return date.toLocaleDateString([], { weekday: 'short' });
}

function atMorning(now: Date, daysAhead: number): number {
	const date = new Date(now);
	date.setDate(date.getDate() + daysAhead);
	date.setHours(MORNING_HOUR, 0, 0, 0);
	return date.getTime();
}

function daysUntilNextMonday(now: Date): number {
	const day = now.getDay();
	return day === 0 ? 1 : 8 - day;
}
