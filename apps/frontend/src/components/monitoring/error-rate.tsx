import { formatPercent } from '@/lib/monitoring-format';
import { cn } from '@/lib/utils';

export const HIGH_ERROR_RATE = 0.05;

export function ErrorRate({ rate }: { rate: number }) {
	return (
		<span className={cn(rate >= HIGH_ERROR_RATE && 'text-destructive')}>
			{rate > 0 ? formatPercent(rate) : '—'}
		</span>
	);
}
