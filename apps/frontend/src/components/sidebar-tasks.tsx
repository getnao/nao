import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useMatch, useNavigate, useParams } from '@tanstack/react-router';
import { AlarmClock, BotIcon, Check, ChevronRight, EllipsisVertical, Trash2, Undo2, UsersIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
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
import type { SidebarTask, TaskSectionConfig } from '@/lib/chat-tasks';
import { useChatActivity, useRunningChatIds } from '@/hooks/use-chat-activity';
import { useSidebarSectionOpen } from '@/hooks/use-sidebar-section-open';
import { useTimeAgo } from '@/hooks/use-time-ago';
import {
	applyTaskAction,
	canSettleTask,
	findNextOpenTask,
	formatSnoozedUntil,
	getSnoozeOptions,
	getVisibleTasks,
	groupTasksByStatus,
	BOTTOM_TASK_SECTIONS,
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
type TaskRowContext = { onAction: TaskActionHandler; resumeOnboardingChatId?: string; openChatId?: string };

export function SidebarTasks({
	isCollapsed,
	isViewer,
	resumeOnboarding,
}: {
	isCollapsed: boolean;
	isViewer: boolean;
	resumeOnboarding: boolean;
}) {
	const { tasks, rowContext } = useSidebarTasks(resumeOnboarding);
	const groups = groupTasksByStatus(tasks);
	const hasTopTasks = TOP_TASK_SECTIONS.some(({ status }) => groups[status].length > 0);

	return (
		<div
			className={cn(
				'flex flex-col flex-1 min-h-0 transition-[opacity,visibility] duration-300',
				hideIf(isCollapsed),
			)}
		>
			<div className='flex-1 min-h-0 overflow-y-auto'>
				<TaskSections sections={TOP_TASK_SECTIONS} groups={groups} rowContext={rowContext} />
				{tasks.length === 0 && (
					<div className='p-4 text-center text-sm text-muted-foreground'>
						{isViewer ? 'No chats shared with you.' : 'Nothing to do yet. Start a new chat!'}
					</div>
				)}
			</div>
			<div className={cn('min-h-0 overflow-y-auto mt-4 pb-2', hasTopTasks && 'max-h-[45%]')}>
				<TaskSections sections={BOTTOM_TASK_SECTIONS} groups={groups} rowContext={rowContext} />
			</div>
		</div>
	);
}

/** Keeps the settle shortcut working while the mobile drawer, and with it the task list, is closed. */
export function SidebarTasksShortcut({ resumeOnboarding }: { resumeOnboarding: boolean }) {
	useSidebarTasks(resumeOnboarding);
	return null;
}

function useSidebarTasks(resumeOnboarding: boolean): { tasks: SidebarTask[]; rowContext: TaskRowContext } {
	const tasks = useChatTasks();
	const openTask = useOpenTask(tasks);
	const resumeOnboardingChatId = resumeOnboarding ? findOnboardingChatId(tasks) : undefined;
	const onAction = useTaskActionWithNextTask(tasks, openTask?.chatId, resumeOnboardingChatId);
	useRegisterOpenChatSettle(openTask, onAction);
	return { tasks, rowContext: { onAction, resumeOnboardingChatId, openChatId: openTask?.chatId } };
}

function TaskSections({
	sections,
	groups,
	rowContext,
}: {
	sections: TaskSectionConfig[];
	groups: Record<ChatTaskStatus, SidebarTask[]>;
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
function useTaskActionWithNextTask(
	tasks: SidebarTask[],
	openChatId: string | undefined,
	resumeOnboardingChatId: string | undefined,
): TaskActionHandler {
	const runTaskAction = useTaskAction();
	const navigate = useNavigate();

	return (chatId, action, snoozeUntil) => {
		runTaskAction(chatId, action, snoozeUntil);
		if (action !== 'settle' || chatId !== openChatId) {
			return;
		}
		const nextTask = findNextOpenTask(tasks, chatId);
		if (nextTask) {
			navigate(getTaskLink(nextTask, resumeOnboardingChatId));
		}
	};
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
			onSettled: () => queryClient.invalidateQueries({ queryKey: tasksQueryKey }),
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
	rowContext,
}: {
	status: ChatTaskStatus;
	label?: string;
	tasks: SidebarTask[];
	rowContext: TaskRowContext;
}) {
	const { isOpen, toggle } = useSidebarSectionOpen(`section:tasks:${status}`);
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

	return (
		<Link
			{...getTaskLink(task, context.resumeOnboardingChatId)}
			className='group relative w-full rounded-md px-2 py-2 min-w-0 flex gap-2 items-center transition-[background-color,opacity]'
			inactiveProps={{
				className: cn(
					'text-sidebar-foreground hover:bg-sidebar-accent',
					isSettled ? 'opacity-60' : 'opacity-90',
				),
			}}
			activeProps={{ className: 'text-foreground bg-sidebar-accent font-medium' }}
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
