import { SimpleTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type UsageLevel = 'low' | 'high' | 'critical';

const BAR_COLORS: Record<UsageLevel, string> = {
	low: 'bg-primary',
	high: 'bg-amber-500',
	critical: 'bg-destructive',
};

export interface UsageBarMarker {
	percent: number;
	label: string;
	tooltip: string;
}

interface UsageBarProps {
	label: string;
	detail: string;
	percent: number;
	hint?: string;
	level?: UsageLevel;
	marker?: UsageBarMarker;
}

/** A labelled bar of how much of a limit is used, turning amber then red as it fills unless `level` says otherwise. */
export function UsageBar({ label, detail, percent, hint, level, marker }: UsageBarProps) {
	const width = clampPercent(percent);
	return (
		<div className='flex flex-col gap-1.5 px-2 py-1'>
			<div className='flex items-center justify-between text-[10px] font-medium uppercase tracking-wide text-muted-foreground'>
				<span>{label}</span>
				<span className='text-[11px] normal-case tracking-normal tabular-nums'>{detail}</span>
			</div>
			<div className='relative'>
				<div
					role='progressbar'
					aria-label={`${label} used`}
					aria-valuenow={Math.round(width)}
					aria-valuemin={0}
					aria-valuemax={100}
					className='h-1.5 overflow-hidden rounded-full bg-muted-foreground/20'
				>
					<div
						className={cn(
							'h-full rounded-full transition-[width] duration-700',
							BAR_COLORS[level ?? usageLevel(width)],
						)}
						style={{ width: `${width}%` }}
					/>
				</div>
				{marker && <UsageBarTick marker={marker} />}
			</div>
			{hint && (
				<p title={hint} className='truncate text-[11px] text-muted-foreground'>
					{hint}
				</p>
			)}
		</div>
	);
}

export function usageLevel(percent: number): UsageLevel {
	if (percent >= 85) {
		return 'critical';
	}
	if (percent >= 65) {
		return 'high';
	}
	return 'low';
}

function UsageBarTick({ marker }: { marker: UsageBarMarker }) {
	return (
		<SimpleTooltip content={marker.tooltip}>
			<span
				role='img'
				tabIndex={0}
				aria-label={`${marker.label}: ${marker.tooltip}`}
				className='absolute -top-1 -bottom-1 flex w-2.5 -translate-x-1/2 cursor-help justify-center rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-ring'
				style={{ left: `${clampPercent(marker.percent)}%` }}
			>
				<span className='w-0.5 rounded-full bg-foreground/70' />
			</span>
		</SimpleTooltip>
	);
}

function clampPercent(percent: number): number {
	return Math.min(100, Math.max(0, percent));
}
