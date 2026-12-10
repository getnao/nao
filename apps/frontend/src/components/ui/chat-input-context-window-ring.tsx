import { useQuery } from '@tanstack/react-query';
import type { UsageLevel } from '@/components/ui/usage-bar';
import { cn } from '@/lib/utils';
import { formatUsd } from '@/lib/monitoring-format';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { UsageBar, usageLevel } from '@/components/ui/usage-bar';
import { trpc } from '@/main';
import { useChatContextUsage } from '@/hooks/use-chat-context-usage';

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

function buildCostText(costUsd: number | null | undefined): string | null {
	return costUsd == null ? null : `Conversation cost: ${formatUsd(costUsd)}`;
}

const RING_COLORS: Record<UsageLevel, string> = {
	low: 'stroke-primary',
	high: 'stroke-amber-500',
	critical: 'stroke-destructive',
};

function ringColor(percent: number): string {
	return RING_COLORS[usageLevel(percent)];
}

export function ContextWindowRingView({
	tokensUsed,
	contextWindow,
	costUsd,
	className,
}: {
	tokensUsed: number;
	contextWindow: number;
	costUsd?: number | null;
	className?: string;
}) {
	const clamped = toPercent(tokensUsed, contextWindow);
	const offset = CIRCUMFERENCE * (1 - clamped / 100);
	const tooltipText = buildTooltipText({ percent: clamped, tokensUsed, contextWindow });
	const costText = buildCostText(costUsd);

	return (
		<Tooltip delayDuration={200}>
			<TooltipTrigger asChild>
				<span
					tabIndex={0}
					aria-label={costText ? `${tooltipText}. ${costText}` : tooltipText}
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
				<p>{tooltipText}</p>
				{costText && <p>{costText}</p>}
			</TooltipContent>
		</Tooltip>
	);
}

export function ContextWindowRing({ className }: { className?: string }) {
	const { contextUsage } = useChatContextUsage();

	if (contextUsage?.contextWindow == null) {
		return null;
	}

	return (
		<ContextWindowRingView
			tokensUsed={contextUsage.tokensUsed}
			contextWindow={contextUsage.contextWindow}
			costUsd={contextUsage.cost.costUsd}
			className={className}
		/>
	);
}

/** A labelled bar of how much of the model's context window the conversation fills. */
export function ContextWindowBar({ tokensUsed, contextWindow }: { tokensUsed: number; contextWindow: number }) {
	const percent = toPercent(tokensUsed, contextWindow);
	return (
		<UsageBar
			label='Context'
			detail={`${percent.toFixed(1)}% · ${formatTokens(tokensUsed)}/${formatTokens(contextWindow)}`}
			percent={percent}
		/>
	);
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
			costUsd={contextUsage.data.cost.costUsd}
			className={className}
		/>
	);
}
