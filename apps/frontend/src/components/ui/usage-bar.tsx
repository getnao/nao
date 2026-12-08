import { cn } from '@/lib/utils';
import { formatLocaleText, useLocale } from '@/contexts/locale.provider';

export type UsageLevel = 'low' | 'high' | 'critical';

const BAR_COLORS: Record<UsageLevel, string> = {
	low: 'bg-primary',
	high: 'bg-amber-500',
	critical: 'bg-destructive',
};

interface UsageBarProps {
	label: string;
	detail: string;
	percent: number;
	hint?: string;
}

/** A labelled bar of how much of a limit is used, turning amber then red as it fills. */
export function UsageBar({ label, detail, percent, hint }: UsageBarProps) {
	const { t } = useLocale();
	const width = Math.min(100, Math.max(0, percent));
	return (
		<div className='flex flex-col gap-1.5 px-2 py-1'>
			<div className='flex items-center justify-between text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>
				<span>{label}</span>
				<span className='normal-case tracking-normal tabular-nums'>{detail}</span>
			</div>
			<div
				role='progressbar'
				aria-label={formatLocaleText(t, '{0} used', [label])}
				aria-valuenow={Math.round(width)}
				aria-valuemin={0}
				aria-valuemax={100}
				className='h-1.5 overflow-hidden rounded-full bg-muted-foreground/20'
			>
				<div
					className={cn('h-full rounded-full transition-[width] duration-700', BAR_COLORS[usageLevel(width)])}
					style={{ width: `${width}%` }}
				/>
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
