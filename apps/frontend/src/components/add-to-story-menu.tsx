import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import type { ReactElement } from 'react';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuLabel,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import StoryIcon from '@/components/ui/story-icon';
import { useOpenStoryInSidePanel } from '@/components/side-panel/open-story-in-side-panel';
import { useSidePanelActions } from '@/contexts/side-panel';
import { useAddChatChartToStory, useAddChatImageToStory } from '@/hooks/use-append-custom-story-block';
import { useChatId } from '@/hooks/use-chat-id';
import { useOpenMentionedStory } from '@/hooks/use-mentioned-stories';

interface StoryTarget {
	chatId: string;
	storyId: string;
	tabIndex?: number;
}

interface AddedToStory {
	chatId: string;
	storySlug: string;
	tabIndex?: number;
}

interface AddToStoryMenuProps {
	label: string;
	stories: ResolvedStory[];
	addToStory: (target: StoryTarget) => Promise<AddedToStory>;
	onAdded?: () => void;
	children: ReactElement;
}

type ChatBlockMenuProps = Omit<AddToStoryMenuProps, 'label' | 'addToStory'>;

export function AddImageToStoryMenu({ imageId, ...props }: ChatBlockMenuProps & { imageId: string }) {
	const { mutateAsync: addImage } = useAddChatImageToStory();
	return <AddToStoryMenu label='Add image to' addToStory={(target) => addImage({ ...target, imageId })} {...props} />;
}

export function AddChartToStoryMenu({
	toolCallId,
	label = 'Add chart to',
	...props
}: ChatBlockMenuProps & { toolCallId: string; label?: string }) {
	const { mutateAsync: addChart } = useAddChatChartToStory();
	return <AddToStoryMenu label={label} addToStory={(target) => addChart({ ...target, toolCallId })} {...props} />;
}

/**
 * Adds something of the conversation at the end of one of its stories, then opens that story.
 * A story of the conversation already open beside it gets it in the tab the user is looking at;
 * slugs are only unique within a conversation, so a mentioned story is opened again instead.
 */
function AddToStoryMenu({ label, stories, addToStory, onAdded, children }: AddToStoryMenuProps) {
	const chatId = useChatId();
	const [isOpen, setIsOpen] = useState(false);
	const { getState: getSidePanelState } = useSidePanelActions();
	const openStory = useOpenMentionedStory(useOpenStoryInSidePanel());
	const { mutate: add, isPending, error, reset } = useMutation({ mutationFn: addToStory });

	const handleOpenChange = (open: boolean) => {
		setIsOpen(open);
		if (!open && !isPending) {
			reset();
		}
	};

	const handleSelect = (event: Event, story: ResolvedStory) => {
		event.preventDefault();
		if (!chatId || isPending) {
			return;
		}
		const sidePanel = getSidePanelState();
		const isOpenBeside =
			sidePanel.isVisible && sidePanel.currentStorySlug === story.slug && sidePanel.chatId === story.chatId;
		add(
			{ chatId, storyId: story.storyId, tabIndex: isOpenBeside ? sidePanel.currentStoryTabIndex : undefined },
			{
				onSuccess: (added) => {
					handleOpenChange(false);
					onAdded?.();
					if (!isOpenBeside) {
						openStory({ ...story, chatId: added.chatId, slug: added.storySlug, tabIndex: added.tabIndex });
					}
				},
			},
		);
	};

	return (
		<DropdownMenu open={isOpen} onOpenChange={handleOpenChange}>
			<DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-64'>
				<DropdownMenuLabel className='text-xs font-normal text-muted-foreground'>{label}</DropdownMenuLabel>
				{stories.map((story) => (
					<DropdownMenuItem
						key={story.storyId}
						disabled={isPending}
						onSelect={(event) => handleSelect(event, story)}
					>
						<StoryIcon />
						<span className='truncate'>{story.title}</span>
					</DropdownMenuItem>
				))}
				{error && (
					<p className='px-2 py-1.5 text-xs text-red-400' role='alert'>
						{error.message}
					</p>
				)}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}
