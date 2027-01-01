import type { ChatTask, ChatTaskAction, ChatTaskStatus } from '@nao/shared/types';

export type SidebarTask = Omit<ChatTask, 'status'> & { status: ChatTaskStatus };

export type TaskSectionConfig = { status: ChatTaskStatus; label?: string };

export type TaskSelection = { chatIds: Set<string>; anchorChatId: string | null };

export const EMPTY_TASK_SELECTION: TaskSelection = { chatIds: new Set(), anchorChatId: null };

/** What needs the user sits at the top of the sidebar, waiting chats first and without a header. */
export const TOP_TASK_SECTIONS: TaskSectionConfig[] = [{ status: 'waiting' }, { status: 'draft', label: 'Drafts' }];

/** What runs or rests without the user sticks to the bottom of the sidebar. */
export const BOTTOM_TASK_SECTIONS: TaskSectionConfig[] = [
	{ status: 'working', label: 'Working' },
	{ status: 'snoozed', label: 'Snoozed' },
	{ status: 'settled', label: 'Settled' },
];

const NEXT_TASK_STATUSES: ChatTaskStatus[] = ['waiting', 'draft', 'working'];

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

export function canSettleTask(task: SidebarTask): boolean {
	return task.status === 'waiting' || task.status === 'snoozed';
}

/** The shown chats that can be selected to settle them together, in sidebar order. */
export function getSelectableChatIds(
	groups: Record<ChatTaskStatus, SidebarTask[]>,
	{ isSectionOpen, openChatId }: { isSectionOpen: (status: ChatTaskStatus) => boolean; openChatId?: string },
): string[] {
	return [...TOP_TASK_SECTIONS, ...BOTTOM_TASK_SECTIONS]
		.flatMap(({ status, label }) =>
			getVisibleTasks(groups[status], { isOpen: !label || isSectionOpen(status), openChatId }),
		)
		.filter(canSettleTask)
		.map((task) => task.chatId);
}

/** Toggles one chat, or with `extendRange` every chat between the last clicked one and this one, all taking the opposite of this chat's state. */
export function toggleTaskSelection(
	selection: TaskSelection,
	orderedChatIds: string[],
	chatId: string,
	extendRange: boolean,
): TaskSelection {
	const shouldSelect = !selection.chatIds.has(chatId);
	const chatIds = new Set(selection.chatIds);
	const range = getSelectionRange(orderedChatIds, extendRange ? selection.anchorChatId : null, chatId);
	range.forEach((id) => {
		if (shouldSelect) {
			chatIds.add(id);
		} else {
			chatIds.delete(id);
		}
	});
	return { chatIds, anchorChatId: chatId };
}

/** Drops the chats that can no longer be selected, and returns the same selection when none dropped. */
export function keepSelectableChats(selection: TaskSelection, selectableChatIds: string[]): TaskSelection {
	const selectable = new Set(selectableChatIds);
	const chatIds = [...selection.chatIds].filter((chatId) => selectable.has(chatId));
	const anchorChatId =
		selection.anchorChatId && selectable.has(selection.anchorChatId) ? selection.anchorChatId : null;
	if (chatIds.length === selection.chatIds.size && anchorChatId === selection.anchorChatId) {
		return selection;
	}
	return { chatIds: new Set(chatIds), anchorChatId };
}

/** The chat to open once one is settled: the next one still open or running, in sidebar order. */
export function findNextOpenTask(tasks: SidebarTask[], settledChatId: string): SidebarTask | undefined {
	const groups = groupTasksByStatus(tasks);
	const openTasks = NEXT_TASK_STATUSES.flatMap((status) => groups[status]);
	const settledIndex = openTasks.findIndex((task) => task.chatId === settledChatId);
	const remainingTasks = openTasks.filter((task) => task.chatId !== settledChatId);
	return remainingTasks[settledIndex] ?? remainingTasks[0];
}

/** A collapsed or capped section still shows the open chat, so the user sees where they are. */
export function getVisibleTasks(
	tasks: SidebarTask[],
	{ isOpen, limit, openChatId }: { isOpen: boolean; limit?: number; openChatId?: string },
): SidebarTask[] {
	if (!isOpen) {
		return tasks.filter((task) => task.chatId === openChatId);
	}
	if (limit === undefined || tasks.length <= limit) {
		return tasks;
	}
	const hiddenOpenTask = tasks.slice(limit).find((task) => task.chatId === openChatId);
	return hiddenOpenTask ? [...tasks.slice(0, limit), hiddenOpenTask] : tasks.slice(0, limit);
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

function getSelectionRange(orderedChatIds: string[], anchorChatId: string | null, chatId: string): string[] {
	const anchorIndex = anchorChatId ? orderedChatIds.indexOf(anchorChatId) : -1;
	const index = orderedChatIds.indexOf(chatId);
	if (anchorIndex === -1 || index === -1) {
		return [chatId];
	}
	return orderedChatIds.slice(Math.min(anchorIndex, index), Math.max(anchorIndex, index) + 1);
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
