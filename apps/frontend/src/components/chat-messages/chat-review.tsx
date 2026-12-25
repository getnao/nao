import { useState } from 'react';
import { CircleAlert, CircleCheck, Hourglass, UserRoundCheck } from 'lucide-react';
import { CHAT_REVIEW_VERDICTS, REVIEW_NOTE_MAX_LENGTH } from '@nao/shared/types';
import type { FormEvent } from 'react';
import type { ChatReviewStatus, ChatReviewVerdict } from '@nao/shared/types';
import type { ChatReview } from '@/hooks/use-chat-reviews';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
	Dialog,
	DialogContent,
	DialogDescription,
	DialogFooter,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import { SimpleTooltip } from '@/components/ui/tooltip';
import {
	useCancelChatReview,
	useDecideChatReview,
	useMessageReviews,
	useRequestChatReview,
} from '@/hooks/use-chat-reviews';
import { getTimeAgo } from '@/lib/time-ago';
import { cn } from '@/lib/utils';

export function AskReviewButton({
	chatId,
	messageId,
	canRequest,
}: {
	chatId: string;
	messageId: string;
	canRequest: boolean;
}) {
	const [isDialogOpen, setIsDialogOpen] = useState(false);
	const [isCancelDialogOpen, setIsCancelDialogOpen] = useState(false);
	const pendingReview = useMessageReviews(chatId, messageId).find((review) => review.status === 'pending');
	const tooltip = pendingReview ? 'Waiting for the data team review · Click to cancel' : 'Ask data team to review';

	if (!pendingReview && !canRequest) {
		return null;
	}

	const handleClick = () => {
		if (pendingReview) {
			setIsCancelDialogOpen(true);
		} else {
			setIsDialogOpen(true);
		}
	};

	return (
		<>
			<SimpleTooltip content={tooltip}>
				<Button
					variant='ghost'
					size='icon-sm'
					onClick={handleClick}
					className={cn(
						'relative hover:rounded-full',
						pendingReview
							? 'rounded-full bg-amber-500/10 text-amber-600 dark:text-amber-500'
							: 'opacity-50 hover:opacity-100',
					)}
					aria-label={pendingReview ? 'Cancel the review request' : 'Ask data team to review'}
				>
					<UserRoundCheck className='size-4' />
				</Button>
			</SimpleTooltip>

			<AskReviewDialog chatId={chatId} messageId={messageId} open={isDialogOpen} onOpenChange={setIsDialogOpen} />
			<CancelReviewDialog
				reviewId={pendingReview?.id}
				open={isCancelDialogOpen && !!pendingReview}
				onOpenChange={setIsCancelDialogOpen}
			/>
		</>
	);
}

export function ChatReviewThread({
	chatId,
	messageId,
	canDecide = isNeverDecidable,
}: {
	chatId: string;
	messageId: string;
	canDecide?: (review: ChatReview) => boolean;
}) {
	const reviews = useMessageReviews(chatId, messageId);

	if (!reviews.length) {
		return null;
	}

	return (
		<div className='flex flex-col gap-2'>
			{reviews.map((review) => (
				<ChatReviewCard key={review.id} review={review} canDecide={canDecide(review)} />
			))}
		</div>
	);
}

export function ChatReviewStatusBadge({ status, className }: { status: ChatReviewStatus; className?: string }) {
	const { Icon, label, className: statusClassName } = STATUS_BADGES[status];
	return (
		<Badge variant='secondary' className={cn(statusClassName, className)}>
			<Icon />
			{label}
		</Badge>
	);
}

export function ChatReviewStatusIcon({ status }: { status: ChatReviewStatus }) {
	const { Icon, label, textClassName } = STATUS_BADGES[status];
	return <Icon className={cn('size-3.5 shrink-0', textClassName)} aria-label={label} role='img' />;
}

function AskReviewDialog({
	chatId,
	messageId,
	open,
	onOpenChange,
}: {
	chatId: string;
	messageId: string;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const [note, setNote] = useState('');
	const requestReview = useRequestChatReview(() => close());

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		requestReview.mutate({ chatId, messageId, note: note.trim() || undefined });
	};

	const close = () => {
		setNote('');
		requestReview.reset();
		onOpenChange(false);
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (nextOpen) {
			onOpenChange(true);
		} else if (!requestReview.isPending) {
			close();
		}
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent showCloseButton={false}>
				<DialogHeader className='text-left'>
					<DialogTitle>Ask the data team to review this answer</DialogTitle>
					<DialogDescription className='text-sm text-muted-foreground font-medium'>
						They will tell you if it is right. You can keep chatting in the meantime.
					</DialogDescription>
				</DialogHeader>

				<form onSubmit={handleSubmit} className='flex flex-col gap-4'>
					<Textarea
						aria-label='What should the data team check'
						placeholder='What should they check? (optional)'
						value={note}
						maxLength={REVIEW_NOTE_MAX_LENGTH}
						onChange={(event) => setNote(event.target.value)}
						rows={4}
						className='resize-none bg-panel'
					/>

					{requestReview.error && (
						<p role='alert' className='text-sm text-destructive'>
							{requestReview.error.message}
						</p>
					)}

					<DialogFooter>
						<Button
							type='button'
							variant='ghost'
							className='rounded-full border'
							onClick={() => handleOpenChange(false)}
							disabled={requestReview.isPending}
						>
							Cancel
						</Button>
						<Button
							type='submit'
							variant='primary-gradient'
							className='rounded-full'
							isLoading={requestReview.isPending}
						>
							Send request
						</Button>
					</DialogFooter>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function CancelReviewDialog({
	reviewId,
	open,
	onOpenChange,
}: {
	reviewId: string | undefined;
	open: boolean;
	onOpenChange: (open: boolean) => void;
}) {
	const cancelReview = useCancelChatReview();

	const handleCancel = () => {
		if (reviewId) {
			cancelReview.mutate({ reviewId }, { onSuccess: () => onOpenChange(false) });
		}
	};

	const handleOpenChange = (nextOpen: boolean) => {
		if (nextOpen) {
			onOpenChange(true);
		} else if (!cancelReview.isPending) {
			cancelReview.reset();
			onOpenChange(false);
		}
	};

	return (
		<Dialog open={open} onOpenChange={handleOpenChange}>
			<DialogContent showCloseButton={false}>
				<DialogHeader className='text-left'>
					<DialogTitle>Cancel the review request?</DialogTitle>
					<DialogDescription className='text-sm text-muted-foreground font-medium'>
						The data team will no longer see it. You can ask again later.
					</DialogDescription>
				</DialogHeader>

				{cancelReview.error && cancelReview.variables?.reviewId === reviewId && (
					<p role='alert' className='text-sm text-destructive'>
						{cancelReview.error.message}
					</p>
				)}

				<DialogFooter>
					<Button
						type='button'
						variant='ghost'
						className='rounded-full border'
						onClick={() => handleOpenChange(false)}
						disabled={cancelReview.isPending}
					>
						Keep request
					</Button>
					<Button
						type='button'
						variant='destructive'
						className='rounded-full'
						isLoading={cancelReview.isPending}
						onClick={handleCancel}
					>
						Cancel request
					</Button>
				</DialogFooter>
			</DialogContent>
		</Dialog>
	);
}

function ChatReviewCard({ review, canDecide }: { review: ChatReview; canDecide: boolean }) {
	const { Icon, label, textClassName } = STATUS_BADGES[review.status];

	return (
		<div className='flex items-start gap-2 rounded-xl border bg-panel/50 p-3 text-sm'>
			<Icon size={16} className={cn('mt-0.5 shrink-0', textClassName)} />
			<div className='flex min-w-0 flex-1 flex-col gap-2'>
				<div className='flex flex-col gap-0.5'>
					<span className={cn('text-xs font-medium uppercase tracking-wide', textClassName)}>{label}</span>
					{review.requestNote && (
						<p className='leading-relaxed whitespace-pre-wrap'>“{review.requestNote}”</p>
					)}
					<p className='text-xs text-muted-foreground'>
						Requested by{' '}
						<span className='font-medium text-foreground'>{review.requesterName ?? 'someone'}</span> ·{' '}
						{getTimeAgo(review.createdAt.getTime()).humanReadable}
					</p>
				</div>

				{review.status !== 'pending' ? (
					<ChatReviewVerdictLine review={review} />
				) : (
					canDecide && <ChatReviewDecisionForm reviewId={review.id} />
				)}
			</div>
		</div>
	);
}

function ChatReviewVerdictLine({ review }: { review: ChatReview }) {
	return (
		<div className='flex flex-col gap-1 border-t pt-2'>
			<p className='text-xs text-muted-foreground'>
				Reviewed by{' '}
				<span className='font-medium text-foreground'>{review.reviewerName ?? 'the data team'}</span>
				{review.reviewedAt && ` · ${getTimeAgo(review.reviewedAt.getTime()).humanReadable}`}
			</p>
			{review.comment && <p className='whitespace-pre-wrap'>{review.comment}</p>}
		</div>
	);
}

function ChatReviewDecisionForm({ reviewId }: { reviewId: string }) {
	const [verdict, setVerdict] = useState<ChatReviewVerdict>();
	const [comment, setComment] = useState('');
	const decideReview = useDecideChatReview();

	const handleSubmit = (event: FormEvent<HTMLFormElement>) => {
		event.preventDefault();
		if (verdict) {
			decideReview.mutate({ reviewId, verdict, comment: comment.trim() || undefined });
		}
	};

	return (
		<form onSubmit={handleSubmit} className='flex flex-col gap-2 border-t pt-2'>
			<div role='group' aria-label='Verdict' className='flex gap-2'>
				{CHAT_REVIEW_VERDICTS.map((option) => (
					<Button
						key={option}
						type='button'
						variant='outline'
						size='sm'
						aria-pressed={verdict === option}
						onClick={() => setVerdict(option)}
						disabled={decideReview.isPending}
						className={cn('rounded-full', verdict === option && STATUS_BADGES[option].className)}
					>
						{STATUS_BADGES[option].label}
					</Button>
				))}
			</div>

			<Textarea
				aria-label='Comment for the requester'
				placeholder='Comment for the requester (optional)'
				value={comment}
				maxLength={REVIEW_NOTE_MAX_LENGTH}
				onChange={(event) => setComment(event.target.value)}
				rows={2}
				className='resize-none bg-background'
			/>

			{decideReview.error && (
				<p role='alert' className='text-sm text-destructive'>
					{decideReview.error.message}
				</p>
			)}

			<Button
				type='submit'
				size='sm'
				className='self-end rounded-full'
				isLoading={decideReview.isPending}
				disabled={!verdict}
			>
				Send review
			</Button>
		</form>
	);
}

function isNeverDecidable() {
	return false;
}

const STATUS_BADGES = {
	pending: {
		Icon: Hourglass,
		label: 'Waiting for review',
		className: 'bg-muted text-muted-foreground',
		textClassName: 'text-muted-foreground',
	},
	approved: {
		Icon: CircleCheck,
		label: 'Approved',
		className: 'bg-green-500/10 text-green-600 dark:text-green-500',
		textClassName: 'text-green-600 dark:text-green-500',
	},
	needs_changes: {
		Icon: CircleAlert,
		label: 'Needs changes',
		className: 'bg-amber-500/10 text-amber-600 dark:text-amber-500',
		textClassName: 'text-amber-600 dark:text-amber-500',
	},
} satisfies Record<ChatReviewStatus, unknown>;
