import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMatch, useNavigate, useParams } from '@tanstack/react-router';
import { AlarmClock, BotIcon, Check, ChevronRight, EllipsisVertical, Trash2, Undo2, UsersIcon, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Button } from './ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSub,
	DropdownMenuSubContent,
	DropdownMenuSubTrigger,
	DropdownMenuTrigger,
} from './ui/dropdown-menu';
import { Link } from './ui/link';
import { Spinner } from './ui/spinner';
import type { ChatTaskAction, ChatTaskStatus } from '@nao/shared/types';
import type { SidebarTask, TaskSectionConfig, TaskSelection } from '@/lib/chat-tasks';
import { useChatActivity, useRunningChatIds } from '@/hooks/use-chat-activity';
import { useSidebarSectionOpen } from '@/hooks/use-sidebar-section-open';
import { useTimeAgo } from '@/hooks/use-time-ago';
import {
	applyTaskAction,
	canSettleTask,
	findNextOpenTask,
	formatSnoozedUntil,
	getSelectableChatIds,
	getSnoozeOptions,
	getVisibleTasks,
	groupTasksByStatus,
	keepSelectableChats,
	toggleTaskSelection,
	BOTTOM_TASK_SECTIONS,
	EMPTY_TASK_SELECTION,
	TOP_TASK_SECTIONS,
	toSidebarTask,
} from '@/lib/chat-tasks';
import { cn, hideIf } from '@/lib/utils';
import { trpc } from '@/main';
import { chatDraftStore, EMPTY_CHAT_DRAFT, useChatDraftPresence } from '@/stores/chat-drafts';
import { setOpenChatSettle } from '@/stores/open-chat-settle';

const TASKS_REFETCH_INTERVAL_MS = 30_000;
const SETTLED_INITIAL_COUNT = 5;

type TaskActionHandler = (chatId: string, action: ChatTaskAction, snoozeUntil?: number) => void;
type TaskSelectHandler = (chatId: string, extendRange: boolean) => void;
type TaskActionsContext = { onAction: TaskActionHandler; resumeOnboardingChatId?: string; openChatId?: string };
type TaskRowContext = TaskActionsContext & { selectedChatIds: Set<string>; onSelect: TaskSelectHandler };
type SectionOpenState = ReturnType<typeof useSidebarSectionOpen>;

export function SidebarTasks({
	isCollapsed,
	isViewer,
	resumeOnboarding,
}: {
	isCollapsed: boolean;
	isViewer: boolean;
	resumeOnboarding: boolean;
}) {
	const { tasks, actionsContext, settleTasks } = useSidebarTasks(resumeOnboarding);
	const groups = groupTasksByStatus(tasks);
	const hasTopTasks = TOP_TASK_SECTIONS.some(({ status }) => groups[status].length > 0);
	const sectionsOpen = useTaskSectionsOpen();
	const isSectionOpen = (status: ChatTaskStatus) => {
		return sectionsOpen[status].isOpen;
	};
	const selection = useTaskSelection(
		getSelectableChatIds(groups, { isSectionOpen, openChatId: actionsContext.openChatId }),
	);
	const rowContext: TaskRowContext = {
		...actionsContext,
		selectedChatIds: selection.selectedChatIds,
		onSelect: selection.toggle,
	};

	const handleSettleSelected = () => {
		settleTasks([...selection.selectedChatIds]);
		selection.clear();
	};

	return (
		<div
			className={cn(
				'flex flex-col flex-1 min-h-0 transition-[opacity,visibility] duration-300',
				hideIf(isCollapsed),
			)}
		>
			{selection.selectedChatIds.size > 0 && (
				<TaskSelectionBar
					count={selection.selectedChatIds.size}
					onSettle={handleSettleSelected}
					onClear={selection.clear}
				/>
			)}
			<div className='flex-1 min-h-0 overflow-y-auto'>
				<TaskSections
					sections={TOP_TASK_SECTIONS}
					groups={groups}
					sectionsOpen={sectionsOpen}
					rowContext={rowContext}
				/>
				{tasks.length === 0 && (
					<div className='p-4 text-center text-sm text-muted-foreground'>
						{isViewer ? 'No chats shared with you.' : 'Nothing to do yet. Start a new chat!'}
					</div>
				)}
			</div>
			<div className={cn('min-h-0 overflow-y-auto mt-4 pb-2', hasTopTasks && 'max-h-[45%]')}>
				<TaskSections
					sections={BOTTOM_TASK_SECTIONS}
					groups={groups}
					sectionsOpen={sectionsOpen}
					rowContext={rowContext}
				/>
			</div>
		</div>
	);
}

/** Keeps the settle shortcut working while the mobile drawer, and with it the task list, is closed. */
export function SidebarTasksShortcut({ resumeOnboarding }: { resumeOnboarding: boolean }) {
	useSidebarTasks(resumeOnboarding);
	return null;
}

function useSidebarTasks(resumeOnboarding: boolean): {
	tasks: SidebarTask[];
	actionsContext: TaskActionsContext;
	settleTasks: (chatIds: string[]) => void;
} {
	const tasks = useChatTasks();
	const openTask = useOpenTask(tasks);
	const resumeOnboardingChatId = resumeOnboarding ? findOnboardingChatId(tasks) : undefined;
	const { onAction, settleTasks } = useTaskActionsWithNextTask(tasks, openTask?.chatId, resumeOnboardingChatId);
	useRegisterOpenChatSettle(openTask, onAction);
	return {
		tasks,
		actionsContext: { onAction, resumeOnboardingChatId, openChatId: openTask?.chatId },
		settleTasks,
	};
}

/** Selected chats that stop being shown or settleable, such as one that starts running, drop out of the selection. */
function useTaskSelection(selectableChatIds: string[]) {
	const [selection, setSelection] = useState<TaskSelection>(EMPTY_TASK_SELECTION);
	const keptSelection = keepSelectableChats(selection, selectableChatIds);
	if (keptSelection !== selection) {
		setSelection(keptSelection);
	}
	const clear = useCallback(() => {
		setSelection(EMPTY_TASK_SELECTION);
	}, []);
	useClearSelectionOnEscape(keptSelection.chatIds.size > 0, clear);

	const toggle: TaskSelectHandler = (chatId, extendRange) => {
		setSelection((previous) => {
			return toggleTaskSelection(previous, selectableChatIds, chatId, extendRange);
		});
	};

	return { selectedChatIds: keptSelection.chatIds, toggle, clear };
}

function useTaskSectionsOpen(): Record<ChatTaskStatus, SectionOpenState> {
	return {
		waiting: useSidebarSectionOpen('section:tasks:waiting'),
		draft: useSidebarSectionOpen('section:tasks:draft'),
		working: useSidebarSectionOpen('section:tasks:working'),
		snoozed: useSidebarSectionOpen('section:tasks:snoozed'),
		settled: useSidebarSectionOpen('section:tasks:settled'),
	};
}

function useClearSelectionOnEscape(hasSelection: boolean, clear: () => void) {
	useEffect(() => {
		if (!hasSelection) {
			return;
		}
		const handleKeyDown = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				clear();
			}
		};
		window.addEventListener('keydown', handleKeyDown);
		return () => window.removeEventListener('keydown', handleKeyDown);
	}, [hasSelection, clear]);
}

function TaskSections({
	sections,
	groups,
	sectionsOpen,
	rowContext,
}: {
	sections: TaskSectionConfig[];
	groups: Record<ChatTaskStatus, SidebarTask[]>;
	sectionsOpen: Record<ChatTaskStatus, SectionOpenState>;
	rowContext: TaskRowContext;
}) {
	return (
		<div>
			{sections.map(({ status, label }) => (
				<TaskSection
					key={status}
					status={status}
					label={label}
					tasks={groups[status]}
					sectionOpen={sectionsOpen[status]}
					rowContext={rowContext}
				/>
			))}
		</div>
	);
}

function useChatTasks(): SidebarTask[] {
	const tasks = useQuery({
		...trpc.chat.listTasks.queryOptions(),
		placeholderData: keepPreviousData,
		refetchInterval: TASKS_REFETCH_INTERVAL_MS,
		refetchOnWindowFocus: true,
	});
	const draftIds = useChatDraftPresence();
	const chatIds = useMemo(() => tasks.data?.map((task) => task.chatId) ?? [], [tasks.data]);
	const runningIds = useRunningChatIds(chatIds);
	useRefetchOnRunChange(runningIds, tasks.refetch);

	return useMemo(
		() =>
			(tasks.data ?? []).map((task) =>
				toSidebarTask(task, runningIds.has(task.chatId), draftIds.has(task.chatId)),
			),
		[tasks.data, runningIds, draftIds],
	);
}

/** A run that starts or ends here changes the server status, such as an answer that now waits for the user. */
function useRefetchOnRunChange(runningIds: Set<string>, refetch: () => unknown) {
	const isFirstRunRef = useRef(true);
	useEffect(() => {
		if (isFirstRunRef.current) {
			isFirstRunRef.current = false;
			return;
		}
		refetch();
	}, [runningIds, refetch]);
}

function useOpenTask(tasks: SidebarTask[]): SidebarTask | undefined {
	const { chatId, shareId } = useParams({ strict: false });
	const onboardingChatId = useMatch({ from: '/_sidebar-layout/onboarding', shouldThrow: false })?.search.chatId;
	const openChatId = chatId ?? onboardingChatId;
	return tasks.find((task) =>
		openChatId ? task.chatId === openChatId : Boolean(shareId) && task.shareId === shareId,
	);
}

/** Settling the open chat moves on to the next chat that is still open or running. */
function useTaskActionsWithNextTask(
	tasks: SidebarTask[],
	openChatId: string | undefined,
	resumeOnboardingChatId: string | undefined,
): { onAction: TaskActionHandler; settleTasks: (chatIds: string[]) => void } {
	const runTaskAction = useTaskAction();
	const navigate = useNavigate();

	const moveOnFromSettledOpenTask = (settledChatIds: string[]) => {
		if (!openChatId || !settledChatIds.includes(openChatId)) {
			return;
		}
		const remainingTasks = tasks.filter(
			(task) => task.chatId === openChatId || !settledChatIds.includes(task.chatId),
		);
		const nextTask = findNextOpenTask(remainingTasks, openChatId);
		if (nextTask) {
			navigate(getTaskLink(nextTask, resumeOnboardingChatId));
		}
	};

	const onAction: TaskActionHandler = (chatId, action, snoozeUntil) => {
		runTaskAction(chatId, action, snoozeUntil);
		if (action === 'settle') {
			moveOnFromSettledOpenTask([chatId]);
		}
	};

	const settleTasks = (chatIds: string[]) => {
		chatIds.forEach((chatId) => {
			runTaskAction(chatId, 'settle');
		});
		moveOnFromSettledOpenTask(chatIds);
	};

	return { onAction, settleTasks };
}

function useRegisterOpenChatSettle(openTask: SidebarTask | undefined, onAction: TaskActionHandler) {
	const onActionRef = useRef(onAction);
	onActionRef.current = onAction;
	const settleChatId = openTask && canSettleTask(openTask) ? openTask.chatId : undefined;

	useEffect(() => {
		if (!settleChatId) {
			return;
		}
		setOpenChatSettle(() => onActionRef.current(settleChatId, 'settle'));
		return () => setOpenChatSettle(null);
	}, [settleChatId]);
}

function useTaskAction(): TaskActionHandler {
	const queryClient = useQueryClient();
	const tasksQueryKey = trpc.chat.listTasks.queryKey();
	const { mutate } = useMutation(
		trpc.chat.updateTask.mutationOptions({
			onMutate: async ({ chatId, action, snoozeUntil }) => {
				await queryClient.cancelQueries({ queryKey: tasksQueryKey });
				queryClient.setQueryData(tasksQueryKey, (previous) =>
					previous?.map((task) =>
						task.chatId === chatId ? applyTaskAction(task, action, snoozeUntil) : task,
					),
				);
			},
			onSettled: () => {
				if (queryClient.isMutating({ mutationKey: trpc.chat.updateTask.mutationKey() }) === 1) {
					return queryClient.invalidateQueries({ queryKey: tasksQueryKey });
				}
			},
		}),
	);

	return (chatId, action, snoozeUntil) => {
		if (action === 'settle') {
			chatDraftStore.set(chatId, EMPTY_CHAT_DRAFT);
		}
		mutate({ chatId, action, snoozeUntil });
	};
}

function TaskSection({
	status,
	label,
	tasks,
	sectionOpen,
	rowContext,
}: {
	status: ChatTaskStatus;
	label?: string;
	tasks: SidebarTask[];
	sectionOpen: SectionOpenState;
	rowContext: TaskRowContext;
}) {
	const { isOpen, toggle } = sectionOpen;
	const [expanded, setExpanded] = useState(false);

	if (tasks.length === 0) {
		return null;
	}

	const showTasks = label ? isOpen : true;
	const isCapped = status === 'settled' && !expanded;
	const visibleTasks = getVisibleTasks(tasks, {
		isOpen: showTasks,
		limit: isCapped ? SETTLED_INITIAL_COUNT : undefined,
		openChatId: rowContext.openChatId,
	});

	return (
		<div className='px-2'>
			{label && <TaskSectionHeader label={label} count={tasks.length} isOpen={isOpen} onToggle={toggle} />}
			<div className='space-y-1'>
				{visibleTasks.map((task) => (
					<TaskRow key={task.chatId} task={task} context={rowContext} />
				))}
				{showTasks && status === 'settled' && tasks.length > SETTLED_INITIAL_COUNT && (
					<button
						type='button'
						onClick={() => setExpanded((previous) => !previous)}
						className='px-2 py-1 text-xs text-muted-foreground cursor-pointer transition-colors hover:text-foreground'
					>
						{expanded ? 'Show less' : 'Show more'}
					</button>
				)}
			</div>
		</div>
	);
}

function TaskSectionHeader({
	label,
	count,
	isOpen,
	onToggle,
}: {
	label: string;
	count: number;
	isOpen: boolean;
	onToggle: () => void;
}) {
	return (
		<button
			type='button'
			onClick={onToggle}
			className='group sticky top-0 z-10 flex items-center gap-2 w-full px-2 pt-3 pb-1.5 text-sm text-muted-foreground bg-sidebar dark:bg-background cursor-pointer'
		>
			<span className='mr-auto'>{label}</span>
			<span className='text-xs tabular-nums'>{count}</span>
			<ChevronRight
				className={cn('size-4 shrink-0 transition-[transform,rotate] duration-200', isOpen && 'rotate-90')}
			/>
		</button>
	);
}

function TaskRow({ task, context }: { task: SidebarTask; context: TaskRowContext }) {
	const activity = useChatActivity(task.chatId);
	const isSettled = task.status === 'settled';
	const isSelected = context.selectedChatIds.has(task.chatId);
	const isSelectable = canSettleTask(task);

	const handleClick = (event: React.MouseEvent<HTMLAnchorElement>) => {
		if (isSelectable && isSelectionClick(event)) {
			event.preventDefault();
			context.onSelect(task.chatId, event.shiftKey);
		}
	};

	return (
		<Link
			{...getTaskLink(task, context.resumeOnboardingChatId)}
			data-selected={isSelected || undefined}
			className='group relative w-full rounded-md px-2 py-2 min-w-0 flex gap-2 items-center select-none transition-[background-color,opacity]'
			inactiveProps={{
				className: isSelected
					? 'text-foreground bg-primary/10 hover:bg-primary/15'
					: cn('text-sidebar-foreground hover:bg-sidebar-accent', isSettled ? 'opacity-60' : 'opacity-90'),
			}}
			activeProps={{
				className: cn('text-foreground font-medium', isSelected ? 'bg-primary/10' : 'bg-sidebar-accent'),
			}}
			onClick={handleClick}
		>
			{task.status === 'working' && <Spinner className='size-3.5 shrink-0' />}
			{(task.status === 'waiting' || activity.unread) && <TaskDot task={task} />}
			<div className='truncate text-sm mr-auto'>{task.isOnboarding ? 'Project setup' : task.title}</div>
			<TaskSourceIcon task={task} />
			<div className='flex items-center group-hover:invisible group-has-data-[state=open]:invisible'>
				<TaskMeta task={task} />
			</div>
			{task.status !== 'working' && <TaskActions task={task} onAction={context.onAction} />}
		</Link>
	);
}

/** Cmd or Ctrl click toggles a chat in the selection, Shift click selects up to it from the last clicked one. */
function isSelectionClick(event: React.MouseEvent<HTMLAnchorElement>) {
	return event.button === 0 && (event.metaKey || event.ctrlKey || event.shiftKey);
}

function TaskSelectionBar({ count, onSettle, onClear }: { count: number; onSettle: () => void; onClear: () => void }) {
	return (
		<div
			role='toolbar'
			aria-label='Selected chats'
			className='mx-2 mb-1 flex items-center gap-1 rounded-md bg-sidebar-accent py-1 pl-3 pr-1'
		>
			<span className='mr-auto text-xs text-muted-foreground tabular-nums'>{count} selected</span>
			<Button variant='ghost' size='sm' className='h-6 px-2 text-xs' onClick={onSettle}>
				<Check />
				Settle
			</Button>
			<Button
				variant='ghost'
				size='icon-xs'
				aria-label='Clear selection'
				title='Clear selection (Esc)'
				onClick={onClear}
			>
				<X />
			</Button>
		</div>
	);
}

/** An unfinished project setup reopens in onboarding, where its controls live. */
function getTaskLink(task: SidebarTask, resumeOnboardingChatId?: string) {
	if (task.chatId === resumeOnboardingChatId) {
		return { to: '/onboarding', search: { chatId: task.chatId } } as const;
	}
	if (task.source === 'shared' && task.shareId) {
		return { to: '/shared-chat/$shareId', params: { shareId: task.shareId } } as const;
	}
	return { to: '/$chatId', params: { chatId: task.chatId } } as const;
}

function findOnboardingChatId(tasks: SidebarTask[]) {
	const onboardingTasks = tasks.filter((task) => task.isOnboarding);
	return onboardingTasks.sort((a, b) => b.activityAt - a.activityAt)[0]?.chatId;
}

function TaskSourceIcon({ task }: { task: SidebarTask }) {
	if (task.source === 'chat') {
		return null;
	}
	const Icon = task.source === 'automation' ? BotIcon : UsersIcon;
	const label = task.source === 'automation' ? 'Automation run' : (task.detail ?? 'Shared with you');
	return (
		<span title={label} className='shrink-0 text-muted-foreground'>
			<Icon className='size-3' aria-label={label} />
		</span>
	);
}

/** A failed automation run shows a red dot, with the failure in its tooltip. */
function TaskDot({ task }: { task: SidebarTask }) {
	const failure = task.status === 'waiting' && task.source === 'automation' ? task.detail : null;
	return (
		<span
			role={failure ? 'img' : undefined}
			title={failure ?? undefined}
			aria-label={failure ?? undefined}
			className={cn('size-1.5 shrink-0 rounded-full', failure ? 'bg-destructive' : 'bg-primary')}
		/>
	);
}

function TaskMeta({ task }: { task: SidebarTask }) {
	const timeAgo = useTimeAgo(task.activityAt);

	if (task.status === 'snoozed' && task.snoozedUntil) {
		return (
			<span className='text-xs text-muted-foreground whitespace-nowrap'>
				{formatSnoozedUntil(task.snoozedUntil, new Date())}
			</span>
		);
	}
	return <span className='text-xs text-muted-foreground whitespace-nowrap'>{timeAgo.humanReadable}</span>;
}

function TaskActions({ task, onAction }: { task: SidebarTask; onAction: TaskActionHandler }) {
	const isDraft = task.status === 'draft';
	const canSettle = task.status !== 'settled';
	const canWake = task.status === 'settled' || task.status === 'snoozed';

	return (
		<div
			className='absolute right-1 top-1/2 -translate-y-1/2 flex items-center gap-0.5 opacity-0 group-hover:opacity-100 has-data-[state=open]:opacity-100'
			onClick={(event) => {
				event.preventDefault();
				event.stopPropagation();
			}}
		>
			{canSettle && !isDraft && (
				<Button
					variant='ghost'
					size='icon-xs'
					aria-label='Settle'
					title='Settle'
					onClick={() => onAction(task.chatId, 'settle')}
				>
					<Check />
				</Button>
			)}
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant='ghost' size='icon-xs' aria-label='Task actions'>
						<EllipsisVertical />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent className='w-auto min-w-40' onClick={(event) => event.stopPropagation()}>
					{canSettle && (
						<DropdownMenuItem onSelect={() => onAction(task.chatId, 'settle')}>
							{isDraft ? <Trash2 /> : <Check />}
							{isDraft ? 'Discard draft' : 'Settle'}
						</DropdownMenuItem>
					)}
					<DropdownMenuSub>
						<DropdownMenuSubTrigger>
							<AlarmClock />
							Snooze
						</DropdownMenuSubTrigger>
						<DropdownMenuSubContent>
							{getSnoozeOptions(new Date()).map((option) => (
								<DropdownMenuItem
									key={option.label}
									onSelect={() => onAction(task.chatId, 'snooze', option.until)}
								>
									{option.label}
								</DropdownMenuItem>
							))}
						</DropdownMenuSubContent>
					</DropdownMenuSub>
					{canWake && (
						<DropdownMenuItem onSelect={() => onAction(task.chatId, 'wake')}>
							<Undo2 />
							Move to waiting
						</DropdownMenuItem>
					)}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
