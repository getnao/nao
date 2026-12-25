import { Layers } from 'lucide-react';

import type { NotificationFeedItem } from '@/components/automations-feed';
import { InboxBreadcrumb } from '@/components/inbox-breadcrumb';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

export function InboxActionsBar({ count, onReview }: { count: number; onReview?: () => void }) {
	if (count === 0) {
		return null;
	}
	return (
		<div className='px-3 pt-3 md:px-4'>
			<div className='flex items-center gap-3 rounded-xl border border-primary/20 bg-primary/5 px-4 py-2.5'>
				<Layers className='size-4 shrink-0 text-primary' />
				<p className='min-w-0 flex-1 truncate text-sm'>
					<span className='font-semibold'>
						{count} {count === 1 ? 'action' : 'actions'}
					</span>{' '}
					waiting
				</p>
				{onReview && (
					<Button size='pill' className='shrink-0 text-sm' onClick={onReview}>
						{count === 1 ? 'Review' : 'Review one by one'}
					</Button>
				)}
			</div>
		</div>
	);
}

export function InboxReviewHeader({
	index,
	total,
	canDecide,
	declineLabel = 'Decline',
	onApprove,
	onDecline,
	onPrevious,
	onSkip,
	onClose,
}: {
	index: number;
	total: number;
	canDecide?: boolean;
	declineLabel?: string;
	onApprove?: () => void;
	onDecline?: () => void;
	onPrevious?: () => void;
	onSkip: () => void;
	onClose: () => void;
}) {
	const canGoPrevious = index > 0;
	return (
		<div className='grid grid-cols-[1fr_minmax(0,42rem)_1fr] items-center border-b px-6 py-3'>
			<InboxBreadcrumb onBack={onClose}>
				<span className='text-foreground'>Review</span>
			</InboxBreadcrumb>
			<div className='px-4 md:px-10'>
				<div className='relative flex items-center gap-1'>
					{Array.from({ length: Math.max(total, 1) }, (_, step) => (
						<span
							key={step}
							className={cn('h-1.5 flex-1 rounded-full', step <= index ? 'bg-primary' : 'bg-secondary')}
						/>
					))}
					<p className='absolute left-full ml-3 text-sm font-semibold whitespace-nowrap'>
						{Math.min(index + 1, total)} of {total}
					</p>
				</div>
			</div>
			<div className='flex justify-end pl-16 md:pl-10'>
				<div className='hidden items-center gap-2 text-xs text-muted-foreground sm:flex'>
					<ShortcutKey label='←' disabled={!canGoPrevious} onClick={onPrevious}>
						Previous
					</ShortcutKey>
					<ShortcutKey label='A' disabled={!canDecide} onClick={onApprove}>
						Approve
					</ShortcutKey>
					<ShortcutKey label='D' disabled={!canDecide} onClick={onDecline}>
						{declineLabel}
					</ShortcutKey>
					<ShortcutKey label='→' onClick={onSkip}>
						Next
					</ShortcutKey>
				</div>
			</div>
		</div>
	);
}

export function remainingReviewItems(
	items: NotificationFeedItem[],
	currentId: string | undefined,
): NotificationFeedItem[] {
	const index = items.findIndex((item) => item.id === currentId);
	return items.slice(Math.max(index + 1, 0));
}

function ShortcutKey({
	label,
	disabled,
	onClick,
	children,
}: {
	label: string;
	disabled?: boolean;
	onClick?: () => void;
	children: string;
}) {
	return (
		<button
			type='button'
			disabled={disabled}
			className='inline-flex cursor-pointer items-center gap-1.5 hover:text-foreground disabled:pointer-events-none disabled:cursor-default disabled:opacity-40'
			onClick={onClick}
		>
			<kbd className='rounded border bg-background px-1.5 font-mono text-[10px]'>{label}</kbd>
			{children}
		</button>
	);
}
