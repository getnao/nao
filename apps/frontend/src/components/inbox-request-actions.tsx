import { ArrowUpRight, Check } from 'lucide-react';
import type { ReviewNotificationPayload } from '@nao/shared/types';

import type { NotificationFeedItem } from '@/components/automations-feed';
import type { DeclineRequestCopy, RequestButtonSize } from '@/components/decline-request-button';
import { DeclineRequestButton, getRequestButtonClassName } from '@/components/decline-request-button';
import { Button } from '@/components/ui/button';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { getReview } from '@/lib/inbox-actions';
import { cn } from '@/lib/utils';

export const CHAT_REVIEW_DECLINE_COPY: DeclineRequestCopy = {
	label: 'Needs changes',
	title: 'What needs to change?',
	description: 'The requester is told and can keep chatting. A comment is optional.',
	placeholder: 'Comment for the requester',
};

export function InboxRequestRowActions({
	item,
	disabled,
	onOpen,
	onDecline,
}: {
	item: NotificationFeedItem;
	disabled?: boolean;
	onOpen: (item: NotificationFeedItem) => void;
	onDecline: (item: NotificationFeedItem, note?: string) => void;
}) {
	return (
		<div className='flex items-center gap-2' onClick={(event) => event.stopPropagation()}>
			<DeclineRequestButton
				disabled={disabled}
				iconOnly
				copy={getDeclineCopy(getReview(item))}
				onDecline={(note) => onDecline(item, note)}
			/>
			<SimpleTooltip content='Open to approve'>
				<Button
					variant='ghost'
					size='icon-xs'
					aria-label='Open to approve'
					className='h-4 font-medium text-muted-foreground hover:bg-transparent hover:text-foreground'
					disabled={disabled}
					onClick={() => onOpen(item)}
				>
					<Check />
				</Button>
			</SimpleTooltip>
		</div>
	);
}

export function InboxRequestDetailActions({
	item,
	disabled,
	layout = 'pane',
	onReview,
	onOpen,
}: {
	item: NotificationFeedItem;
	disabled?: boolean;
	layout?: 'pane' | 'review';
	onReview: (item: NotificationFeedItem, isApproved: boolean, note?: string) => void;
	onOpen?: () => void;
}) {
	const review = getReview(item);
	if (!review || review.role !== 'approver' || review.status !== 'pending') {
		return null;
	}

	const size = 'default';
	const decide = (
		<div className='flex items-center gap-2'>
			<DeclineRequestButton
				disabled={disabled}
				size={size}
				copy={getDeclineCopy(review)}
				onDecline={(note) => onReview(item, false, note)}
			/>
			<Button
				size={size}
				className={getRequestButtonClassName(size)}
				disabled={disabled}
				onClick={() => onReview(item, true)}
			>
				Approve
			</Button>
		</div>
	);

	const openSubject = onOpen && (
		<InboxOpenButton label={review.kind === 'chat_review' ? 'Open chat' : undefined} size={size} onClick={onOpen} />
	);

	if (layout === 'review') {
		return (
			<div className='flex flex-wrap items-center gap-2 pt-1'>
				{openSubject}
				<div className='ml-auto flex items-center gap-2'>{decide}</div>
			</div>
		);
	}

	return (
		<div className='flex flex-wrap items-center gap-2'>
			{openSubject}
			<div className='ml-auto'>{decide}</div>
		</div>
	);
}

export function InboxOpenButton({
	label = 'Open story',
	size = 'pill',
	className,
	onClick,
}: {
	label?: string;
	size?: RequestButtonSize;
	className?: string;
	onClick: () => void;
}) {
	return (
		<Button
			variant='outline'
			size={size}
			className={cn(getRequestButtonClassName(size), className)}
			onClick={onClick}
		>
			{label}
			<ArrowUpRight />
		</Button>
	);
}

function getDeclineCopy(review: ReviewNotificationPayload | null): DeclineRequestCopy | undefined {
	return review?.kind === 'chat_review' ? CHAT_REVIEW_DECLINE_COPY : undefined;
}
