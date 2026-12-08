import { formatLocaleText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { ChevronUp, ChevronDown } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type NavSegmentProps = {
	label: string;
	current: number;
	total: number;
	color: 'amber' | 'green' | 'red';
	onPrev: () => void;
	onNext: () => void;
};

const DOT_COLORS: Record<NavSegmentProps['color'], string> = {
	amber: 'bg-amber-400',
	green: 'bg-green-600',
	red: 'bg-red-500',
};

function NavSegment({ label, current, total, color, onPrev, onNext }: NavSegmentProps) {
	const { t: translateSettingsTemplate } = useLocale();
	const isSingle = total === 1;
	return (
		<div className='flex h-6.5 items-center gap-1.5 pl-2.5 pr-0.5 border-r border-border last:border-r-0'>
			<span className={cn('size-1.5 rounded-full flex-shrink-0', DOT_COLORS[color])} />
			<span className='text-xs text-muted-foreground whitespace-nowrap'>
				<span className='font-medium text-foreground'>{current > total ? 0 : current}</span>
				{' / '}
				{total} {label}
			</span>
			<div className='flex items-center gap-0.5'>
				<Button
					variant='ghost-muted'
					size='icon-xs'
					className='rounded-full hover:rounded-full'
					onClick={onPrev}
					disabled={!isSingle && current <= 1}
					aria-label={formatLocaleText(translateSettingsTemplate, "Previous {0}", [label])}
				>
					<ChevronUp className='size-3.5' />
				</Button>
				<Button
					variant='ghost-muted'
					size='icon-xs'
					className='rounded-full hover:rounded-full'
					onClick={onNext}
					disabled={!isSingle && current >= total}
					aria-label={formatLocaleText(translateSettingsTemplate, "Next {0}", [label])}
				>
					<ChevronDown className='size-3.5' />
				</Button>
			</div>
		</div>
	);
}

type InlineStatusBarProps = {
	feedbackCurrent: number;
	feedbackTotal: number;
	feedbackVote?: 'up' | 'down' | null;
	errorCurrent: number;
	errorTotal: number;
	onPrevFeedback: () => void;
	onNextFeedback: () => void;
	onPrevError: () => void;
	onNextError: () => void;
	className?: string;
};

function feedbackColor(vote: 'up' | 'down' | null | undefined): NavSegmentProps['color'] {
	if (vote === 'up') {
		return 'green';
	}
	if (vote === 'down') {
		return 'red';
	}
	return 'amber';
}

export function InlineStatusBar({
	feedbackCurrent,
	feedbackTotal,
	feedbackVote,
	errorCurrent,
	errorTotal,
	onPrevFeedback,
	onNextFeedback,
	onPrevError,
	onNextError,
	className,
}: InlineStatusBarProps) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	if (feedbackTotal === 0 && errorTotal === 0) {
		return null;
	}

	return (
		<div
			className={cn(
				'inline-flex items-stretch',
				'border border-border rounded-full bg-muted/30 overflow-hidden',
				className,
			)}
		>
			{feedbackTotal > 0 && (
				<NavSegment
					label={feedbackTotal > 1 ? t("feedbacks") : t("feedback")}
					current={feedbackCurrent}
					total={feedbackTotal}
					color={feedbackColor(feedbackVote)}
					onPrev={onPrevFeedback}
					onNext={onNextFeedback}
				/>
			)}
			{errorTotal > 0 && (
				<NavSegment
					label={errorTotal > 1 ? t("errors") : translateSettingsText("error")}
					current={errorCurrent}
					total={errorTotal}
					color='red'
					onPrev={onPrevError}
					onNext={onNextError}
				/>
			)}
		</div>
	);
}
