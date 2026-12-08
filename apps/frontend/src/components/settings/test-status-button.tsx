import { formatLocaleText, useLocale } from '@/contexts/locale.provider';
import { FlaskConical } from 'lucide-react';

import type { ChangesRunResult } from '@/hooks/use-latest-changes-run';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function TestStatusButton({
	label,
	result,
	disabled,
	onClick,
}: {
	label: string;
	result: ChangesRunResult | null;
	disabled?: boolean;
	onClick: () => void;
}) {
	const { t } = useLocale();
	if (!result) {
		return (
			<Button
				variant='ghost-muted'
				size='icon-xs'
				aria-label={label}
				title={label}
				disabled={disabled}
				onClick={onClick}
			>
				<FlaskConical />
			</Button>
		);
	}

	const hasPassedAll = result.passedTests === result.testCount;
	return (
		<button
			type='button'
			aria-label={label}
			title={getResultTitle(result, t)}
			disabled={disabled}
			onClick={onClick}
			className={cn(
				'h-5 shrink-0 cursor-pointer rounded-full px-1.5 font-mono text-[10.5px] transition-colors disabled:cursor-not-allowed disabled:opacity-50',
				result.isOutdated && 'bg-muted text-muted-foreground hover:bg-muted/70',
				!result.isOutdated &&
					hasPassedAll &&
					'bg-emerald-500/12 text-emerald-700 hover:bg-emerald-500/20 dark:text-emerald-400',
				!result.isOutdated &&
					!hasPassedAll &&
					'bg-amber-500/12 text-amber-700 hover:bg-amber-500/20 dark:text-amber-400',
			)}
		>
			{getResultMark(result)} {result.passedTests}/{result.testCount}
		</button>
	);
}

function getResultMark(result: ChangesRunResult): string {
	if (result.isOutdated) {
		return '↻';
	}
	return result.passedTests === result.testCount ? '✓' : '!';
}

function getResultTitle(result: ChangesRunResult, t: (text: string) => string): string {
	return result.isOutdated
		? formatLocaleText(t, '{0} of {1} tests passed before the latest changes. Test again', [result.passedTests, result.testCount])
		: formatLocaleText(t, '{0} of {1} tests passed on the latest run', [result.passedTests, result.testCount]);
}
