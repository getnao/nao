import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Archive, ArchiveRestore, CopyPlus, ShieldCheck, Star, ThumbsDown, ThumbsUp, Upload } from 'lucide-react';
import { useState } from 'react';
import type { LucideIcon } from 'lucide-react';
import type { FeedbackVote } from '@/components/chat-messages/assistant-message-actions';

import { FeedbackDialog } from '@/components/chat-messages/assistant-message-actions';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { usePermissions } from '@/hooks/use-permissions';
import { useDuplicateStory } from '@/hooks/use-duplicate-story';
import { useToggleFavorite } from '@/hooks/use-toggle-favorite';
import { useToggleStoryCertification } from '@/hooks/use-toggle-story-certification';
import { invalidateStoryArchiveCaches } from '@/lib/stories-cache';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface ShareButtonProps {
	isShared: boolean;
	onShare: () => void;
	disabled?: boolean;
}

export function ShareButton({ isShared, onShare, disabled = false }: ShareButtonProps) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className='hover:rounded-full'
					onClick={onShare}
					disabled={disabled}
					aria-label='Share'
				>
					<Upload className={cn('size-3.5', isShared && 'text-primary')} strokeWidth={2.25} />
				</Button>
			</TooltipTrigger>
			<TooltipContent>Share</TooltipContent>
		</Tooltip>
	);
}

/** Copies the viewed version when given, the latest one otherwise. */
export function StoryDuplicateMenuItem({ storyId, versionNumber }: { storyId: string; versionNumber?: number }) {
	const { data: resolvedStory } = useQuery(trpc.story.resolve.queryOptions({ storyId }));
	const { duplicate, isPending } = useDuplicateStory(resolvedStory?.projectId);

	return (
		<DropdownMenuItem onSelect={() => duplicate(storyId, versionNumber)} disabled={!resolvedStory || isPending}>
			<CopyPlus strokeWidth={2.25} />
			<span>Duplicate</span>
		</DropdownMenuItem>
	);
}

export function StoryArchiveMenuItem({ storyId }: { storyId: string }) {
	const { canToggle, isArchived, isPending, toggle } = useStoryArchiveToggle(storyId);

	if (!canToggle) {
		return null;
	}

	return (
		<DropdownMenuItem onSelect={toggle} disabled={isPending}>
			{isArchived ? <ArchiveRestore strokeWidth={2.25} /> : <Archive strokeWidth={2.25} />}
			<span>{isArchived ? 'Unarchive' : 'Archive'}</span>
		</DropdownMenuItem>
	);
}

export function StoryFavoriteMenuItem({ storyId }: { storyId: string }) {
	const { isFavorited, toggle, isPending } = useStoryFavorite(storyId);

	return (
		<DropdownMenuItem onSelect={toggle} disabled={isPending}>
			<Star className={cn(isFavorited && 'fill-foreground')} strokeWidth={2.25} />
			<span>{isFavorited ? 'Remove from favorites' : 'Add to favorites'}</span>
		</DropdownMenuItem>
	);
}

export function StoryCertifyMenuItem({ storyId }: { storyId: string }) {
	const { isAdmin } = usePermissions();
	const certification = useQuery({
		...trpc.story.getCertification.queryOptions({ storyId }),
		enabled: isAdmin,
		retry: false,
	});
	const { toggle, isPending } = useToggleStoryCertification();

	if (!isAdmin || !certification.data) {
		return null;
	}

	const { certifiedAt, certifiedByName } = certification.data;
	const isCertified = certifiedAt !== null;

	return (
		<DropdownMenuItem
			onSelect={() => toggle(storyId)}
			disabled={isPending}
			title={isCertified && certifiedByName ? `Certified by ${certifiedByName}` : undefined}
		>
			<ShieldCheck className={cn(isCertified && 'fill-foreground/20')} strokeWidth={2.25} />
			<span>{isCertified ? 'Remove certification' : 'Certify'}</span>
		</DropdownMenuItem>
	);
}

export function StoryFavoritedButton({ storyId }: { storyId: string }) {
	const { isFavorited, toggle, isPending } = useStoryFavorite(storyId);

	if (!isFavorited) {
		return null;
	}

	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className='hover:rounded-full'
					onClick={toggle}
					disabled={isPending}
					aria-label='Remove from favorites'
				>
					<Star className='size-3.5 fill-foreground' strokeWidth={2.25} />
				</Button>
			</TooltipTrigger>
			<TooltipContent>Remove from favorites</TooltipContent>
		</Tooltip>
	);
}

export function StoryFeedbackButtons({ storyId }: { storyId: string }) {
	const [dialogVote, setDialogVote] = useState<FeedbackVote>('down');
	const [isDialogOpen, setIsDialogOpen] = useState(false);
	const { data: feedback } = useQuery(trpc.feedback.getStoryFeedback.queryOptions({ storyId }));
	const submitFeedback = useMutation(
		trpc.feedback.submitStoryFeedback.mutationOptions({
			onSuccess: (data, _, __, ctx) => {
				ctx.client.setQueryData(trpc.feedback.getStoryFeedback.queryKey({ storyId }), data);
			},
		}),
	);

	const openDialog = (vote: FeedbackVote) => {
		setDialogVote(vote);
		setIsDialogOpen(true);
	};

	const handleSubmit = (explanation: string | undefined, vote: FeedbackVote) => {
		submitFeedback.mutate({ storyId, vote, explanation });
		setIsDialogOpen(false);
	};

	return (
		<>
			<div className='flex items-center'>
				<StoryFeedbackButton
					Icon={ThumbsUp}
					label='Good story'
					isActive={feedback?.vote === 'up'}
					activeClassName='text-primary'
					disabled={submitFeedback.isPending}
					onClick={() => openDialog('up')}
				/>
				<StoryFeedbackButton
					Icon={ThumbsDown}
					label='Bad story'
					isActive={feedback?.vote === 'down'}
					activeClassName='text-destructive'
					disabled={submitFeedback.isPending}
					onClick={() => openDialog('down')}
				/>
			</div>

			<FeedbackDialog
				open={isDialogOpen}
				onOpenChange={setIsDialogOpen}
				onSubmit={handleSubmit}
				isPending={submitFeedback.isPending}
				defaultVote={dialogVote}
				subject='story'
			/>
		</>
	);
}

interface StoryFeedbackButtonProps {
	Icon: LucideIcon;
	label: string;
	isActive: boolean;
	activeClassName: string;
	disabled: boolean;
	onClick: () => void;
}

function StoryFeedbackButton({ Icon, label, isActive, activeClassName, disabled, onClick }: StoryFeedbackButtonProps) {
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className={cn('hover:rounded-full', isActive && activeClassName)}
					onClick={onClick}
					disabled={disabled}
					aria-label={label}
					aria-pressed={isActive}
				>
					<Icon className='size-4' strokeWidth={1.75} />
				</Button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

function useStoryArchiveToggle(storyId: string) {
	const queryClient = useQueryClient();
	const { isAdmin, isViewer } = usePermissions();
	const { data: story } = useQuery({ ...trpc.story.resolve.queryOptions({ storyId }), retry: false });
	const { data: project } = useQuery(trpc.project.getCurrent.queryOptions());
	const mutationOptions = { onSuccess: () => invalidateStoryArchiveCaches(queryClient) };
	const archive = useMutation(trpc.story.archiveShared.mutationOptions(mutationOptions));
	const unarchive = useMutation(trpc.story.unarchiveShared.mutationOptions(mutationOptions));
	const isArchived = story?.isArchived ?? false;

	return {
		canToggle: !!story && story.projectId === project?.id && (story.isOwner || isAdmin) && !isViewer,
		isArchived,
		isPending: archive.isPending || unarchive.isPending,
		toggle: () => (isArchived ? unarchive : archive).mutate({ storyId }),
	};
}

function useStoryFavorite(storyId: string) {
	const { toggle, isPending } = useToggleFavorite('story');
	const { data: favorites } = useQuery(trpc.favorite.list.queryOptions());
	const isFavorited = favorites?.storyIds.includes(storyId) ?? false;

	return {
		isFavorited,
		isPending,
		toggle: () => {
			toggle(storyId);
		},
	};
}
