import { useQuery } from '@tanstack/react-query';
import type { UIMessage } from '@nao/backend/chat';
import { cn } from '@/lib/utils';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { trpc } from '@/main';
import { useChatId } from '@/hooks/use-chat-id';
import { useAgentContext, useAgentMessagesSelector } from '@/contexts/agent.provider';

const RADIUS = 8;
const CIRCUMFERENCE = 2 * Math.PI * RADIUS;

/** At least 0.1% once any token is used, so a started conversation never reads as empty. */
function toPercent(tokensUsed: number, contextWindow: number): number {
	if (tokensUsed <= 0) {
		return 0;
	}
	const percent = parseFloat(((tokensUsed / contextWindow) * 100).toFixed(1));
	return Math.min(100, Math.max(0.1, percent));
}

function formatTokens(n: number): string {
	if (n >= 1_000_000) {
		return `${(n / 1_000_000).toFixed(1)}M`;
	}
	if (n >= 1_000) {
		return `${(n / 1_000).toFixed(1)}K`;
	}
	return String(n);
}

function buildTooltipText({
	percent,
	tokensUsed,
	contextWindow,
}: {
	percent: number;
	tokensUsed: number;
	contextWindow: number;
}): string {
	const percentLabel = percent.toFixed(1);
	return `${percentLabel}% · ${formatTokens(tokensUsed)}/${formatTokens(contextWindow)} context used`;
}

type UsageLevel = 'low' | 'high' | 'critical';

const RING_COLORS: Record<UsageLevel, string> = {
	low: 'stroke-primary',
	high: 'stroke-amber-500',
	critical: 'stroke-destructive',
};

const BAR_COLORS: Record<UsageLevel, string> = {
	low: 'bg-primary',
	high: 'bg-amber-500',
	critical: 'bg-destructive',
};

function ringColor(percent: number): string {
	return RING_COLORS[usageLevel(percent)];
}

function barColor(percent: number): string {
	return BAR_COLORS[usageLevel(percent)];
}

function usageLevel(percent: number): UsageLevel {
	if (percent >= 85) {
		return 'critical';
	}
	if (percent >= 65) {
		return 'high';
	}
	return 'low';
}

export function ContextWindowRingView({
	tokensUsed,
	contextWindow,
	className,
}: {
	tokensUsed: number;
	contextWindow: number;
	className?: string;
}) {
	const clamped = toPercent(tokensUsed, contextWindow);
	const offset = CIRCUMFERENCE * (1 - clamped / 100);
	const tooltipText = buildTooltipText({ percent: clamped, tokensUsed, contextWindow });

	return (
		<Tooltip delayDuration={200}>
			<TooltipTrigger asChild>
				<span
					tabIndex={0}
					aria-label={tooltipText}
					className={cn(
						'inline-flex shrink-0 rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring/50 focus-visible:ring-offset-2 focus-visible:ring-offset-background',
						className,
					)}
				>
					<svg width='20' height='20' viewBox='0 0 20 20' className='-rotate-90' aria-hidden='true'>
						<circle
							cx='10'
							cy='10'
							r={RADIUS}
							fill='none'
							strokeWidth='2.5'
							className='stroke-muted-foreground/20'
						/>
						<circle
							cx='10'
							cy='10'
							r={RADIUS}
							fill='none'
							strokeWidth='2.5'
							strokeLinecap='round'
							strokeDasharray={CIRCUMFERENCE}
							strokeDashoffset={offset}
							className={cn('transition-[stroke-dashoffset,stroke] duration-700', ringColor(clamped))}
						/>
					</svg>
				</span>
			</TooltipTrigger>
			<TooltipContent side='top' align='center'>
				{tooltipText}
			</TooltipContent>
		</Tooltip>
	);
}

export function ContextWindowRing({ className }: { className?: string }) {
	const contextUsage = useContextUsage();

	if (!contextUsage) {
		return null;
	}

	return (
		<ContextWindowRingView
			tokensUsed={contextUsage.tokensUsed}
			contextWindow={contextUsage.contextWindow}
			className={className}
		/>
	);
}

/** A labelled bar of how much of the model's context window the conversation fills. */
export function ContextWindowBar() {
	const contextUsage = useContextUsage();

	if (!contextUsage) {
		return null;
	}

	const percent = toPercent(contextUsage.tokensUsed, contextUsage.contextWindow);
	return (
		<div className='flex flex-col gap-1.5 px-2 py-1'>
			<div className='flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
				<span>Context window</span>
				<span className='normal-case tracking-normal tabular-nums'>
					{percent.toFixed(1)}% · {formatTokens(contextUsage.tokensUsed)}/
					{formatTokens(contextUsage.contextWindow)}
				</span>
			</div>
			<div
				role='progressbar'
				aria-label='Context window used'
				aria-valuenow={Math.round(percent)}
				aria-valuemin={0}
				aria-valuemax={100}
				className='h-1.5 overflow-hidden rounded-full bg-muted-foreground/20'
			>
				<div
					className={cn('h-full rounded-full transition-[width] duration-700', barColor(percent))}
					style={{ width: `${percent}%` }}
				/>
			</div>
		</div>
	);
}

/** The conversation's context usage, once the agent answered and while it is not running. */
function useContextUsage() {
	const chatId = useChatId();
	const { selectedModel, isRunning } = useAgentContext();
	const hasAssistantMessage = useAgentMessagesSelector(hasSomeAssistantMessage);

	const contextUsage = useQuery(
		trpc.chat.getContextUsage.queryOptions(
			{
				chatId: chatId ?? '',
				model: selectedModel ?? undefined,
			},
			{
				enabled: !!chatId && !isRunning && hasAssistantMessage && !!selectedModel,
				staleTime: 0,
				refetchOnWindowFocus: false,
			},
		),
	);

	const contextWindow = contextUsage.data?.contextWindow;
	if (!hasAssistantMessage || contextWindow == null) {
		return null;
	}
	return { tokensUsed: contextUsage.data?.tokensUsed ?? 0, contextWindow };
}

function hasSomeAssistantMessage(messages: UIMessage[]): boolean {
	return messages.some((message) => message.role === 'assistant');
}

export function ReplayContextWindowRing({ chatId, className }: { chatId: string; className?: string }) {
	const contextUsage = useQuery(
		trpc.project.getChatReplayContextUsage.queryOptions(
			{ chatId },
			{
				enabled: !!chatId,
			},
		),
	);

	if (contextUsage.data?.contextWindow == null) {
		return null;
	}

	return (
		<ContextWindowRingView
			tokensUsed={contextUsage.data.tokensUsed}
			contextWindow={contextUsage.data.contextWindow}
			className={className}
		/>
	);
}
