// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { forwardRef } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTestQueryClient } from '../helpers/query-client';
import type { ChatTask } from '@nao/shared/types';
import type { ComponentProps } from 'react';

import { SidebarTasks } from '@/components/sidebar-tasks';

const mocks = vi.hoisted(() => ({
	tasks: [] as ChatTask[],
	updateTask: vi.fn(),
	navigate: vi.fn(),
	params: {} as { chatId?: string },
}));

vi.mock('@tanstack/react-router', () => ({
	useNavigate: () => mocks.navigate,
	useParams: () => mocks.params,
	useMatch: () => undefined,
	Link: forwardRef<
		HTMLAnchorElement,
		ComponentProps<'a'> & { to: string; inactiveProps?: { className?: string }; activeProps?: unknown }
	>(({ to, inactiveProps, activeProps: _activeProps, className, ...props }, ref) => (
		<a ref={ref} href={to} className={`${className} ${inactiveProps?.className ?? ''}`} {...props} />
	)),
}));

vi.mock('@/main', () => ({
	trpc: {
		chat: {
			listTasks: {
				queryKey: () => [['chat', 'listTasks']],
				queryOptions: () => ({ queryKey: [['chat', 'listTasks']], queryFn: async () => mocks.tasks }),
			},
			updateTask: {
				mutationKey: () => [['chat', 'updateTask']],
				mutationOptions: (options: object) => ({
					...options,
					mutationKey: [['chat', 'updateTask']],
					mutationFn: mocks.updateTask,
				}),
			},
		},
	},
}));

const TASK: ChatTask = {
	chatId: 'chat-1',
	title: 'Chat 1',
	source: 'chat',
	status: 'waiting',
	detail: null,
	activityAt: 0,
	snoozedUntil: null,
	isOnboarding: false,
};

describe('SidebarTasks', () => {
	beforeEach(() => {
		localStorage.clear();
		mocks.updateTask.mockReset().mockResolvedValue(undefined);
		mocks.navigate.mockReset();
		mocks.params = {};
		mocks.tasks = [
			{ ...TASK, chatId: 'a', title: 'Chat A' },
			{ ...TASK, chatId: 'b', title: 'Chat B' },
			{ ...TASK, chatId: 'c', title: 'Chat C' },
			{ ...TASK, chatId: 'd', title: 'Chat D' },
			{ ...TASK, chatId: 'settled', title: 'Chat settled', status: 'settled' },
		];
	});
	afterEach(cleanup);

	it('settles every chat selected with Cmd and Shift clicks', async () => {
		await renderTasks();

		fireEvent.click(rowOf('Chat A'), { metaKey: true });
		fireEvent.click(rowOf('Chat C'), { shiftKey: true });
		fireEvent.click(rowOf('Chat B'), { ctrlKey: true });

		expect(selectedTitles()).toEqual(['Chat A', 'Chat C']);

		const toolbar = selectionToolbar();
		expect(within(toolbar).getByText('2 selected')).toBeTruthy();
		fireEvent.click(within(toolbar).getByRole('button', { name: 'Settle' }));

		await waitFor(() => expect(mocks.updateTask).toHaveBeenCalledTimes(2));
		expect(mocks.updateTask.mock.calls.map(([input]) => input)).toEqual([
			{ chatId: 'a', action: 'settle', snoozeUntil: undefined },
			{ chatId: 'c', action: 'settle', snoozeUntil: undefined },
		]);
		expect(screen.queryByRole('toolbar')).toBeNull();
	});

	it('unselects a range with a Shift click on a selected chat', async () => {
		await renderTasks();

		fireEvent.click(rowOf('Chat A'), { metaKey: true });
		fireEvent.click(rowOf('Chat D'), { shiftKey: true });
		fireEvent.click(rowOf('Chat B'), { shiftKey: true });

		expect(selectedTitles()).toEqual(['Chat A']);
		expect(screen.getByText('1 selected')).toBeTruthy();
	});

	it('leaves the chats of a collapsed section out of a range', async () => {
		localStorage.setItem('sidebar-collapsed-sections', JSON.stringify(['section:tasks:snoozed']));
		mocks.params = { chatId: 'snoozed-2' };
		mocks.tasks = [
			{ ...TASK, chatId: 'a', title: 'Chat A' },
			{ ...TASK, chatId: 'snoozed-1', title: 'Snoozed 1', status: 'snoozed' },
			{ ...TASK, chatId: 'snoozed-2', title: 'Snoozed 2', status: 'snoozed' },
		];
		await renderTasks();

		fireEvent.click(rowOf('Chat A'), { metaKey: true });
		fireEvent.click(rowOf('Snoozed 2'), { shiftKey: true });
		fireEvent.click(within(selectionToolbar()).getByRole('button', { name: 'Settle' }));

		await waitFor(() => expect(mocks.updateTask).toHaveBeenCalledTimes(2));
		expect(mocks.updateTask.mock.calls.map(([input]) => input.chatId)).toEqual(['a', 'snoozed-2']);
	});

	it.each([
		['a plain click', 'Chat A', {}],
		['a modified click on a settled chat', 'Chat settled', { metaKey: true }],
	])('leaves %s to the link', async (_label, title, modifiers) => {
		await renderTasks();

		expect(isClickLeftToLink(rowOf(title), modifiers)).toBe(true);
		expect(selectedTitles()).toEqual([]);
	});

	it('clears the selection with Escape', async () => {
		await renderTasks();

		fireEvent.click(rowOf('Chat A'), { metaKey: true });
		fireEvent.keyDown(window, { key: 'Escape' });

		expect(selectedTitles()).toEqual([]);
		expect(screen.queryByRole('toolbar')).toBeNull();
	});
});

async function renderTasks() {
	const queryClient = createTestQueryClient();
	render(
		<QueryClientProvider client={queryClient}>
			<SidebarTasks isCollapsed={false} isViewer={false} resumeOnboarding={false} />
		</QueryClientProvider>,
	);
	await screen.findByText('Chat A');
	await act(async () => {});
}

function selectionToolbar() {
	return screen.getByRole('toolbar', { name: 'Selected chats' });
}

function rowOf(title: string) {
	return screen.getByText(title).closest('a')!;
}

/** Stops jsdom from following the link once the app had its chance to prevent the click. */
function isClickLeftToLink(row: HTMLElement, modifiers: object) {
	let wasPrevented = true;
	const recordAndStop = (event: Event) => {
		wasPrevented = event.defaultPrevented;
		event.preventDefault();
	};
	window.addEventListener('click', recordAndStop, { once: true });
	fireEvent.click(row, modifiers);
	return !wasPrevented;
}

function selectedTitles() {
	return Array.from(document.querySelectorAll('a[data-selected]')).map(
		(row) => row.querySelector('.truncate')?.textContent,
	);
}
