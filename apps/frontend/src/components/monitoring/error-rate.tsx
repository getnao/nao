import { formatPercent } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';

export const HIGH_ERROR_RATE = 0.05;

/** A null rate means nothing ran, which differs from runs that all succeeded. */
export function ErrorRate({ rate }: { rate: number | null }) {
	if (rate === null) {
		return <span className='text-muted-foreground'>—</span>;
	}
	const isHigh = rate >= HIGH_ERROR_RATE;
	return (
		<span className={cn(isHigh && 'text-destructive')}>
			{isHigh && <span className='sr-only'>High error rate:</span>}
			{formatPercent(rate)}
		</span>
	);
}
