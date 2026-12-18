import { useState } from 'react';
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
import { useAddChatImageToStory } from '@/hooks/use-append-custom-story-block';
import { useChatId } from '@/hooks/use-chat-id';
import { useOpenMentionedStory } from '@/hooks/use-mentioned-stories';

interface AddImageToStoryMenuProps {
	imageId: string;
	stories: ResolvedStory[];
	onAdded?: () => void;
	children: ReactElement;
}

/** Adds an image of the conversation at the end of one of its stories, then opens that story. */
export function AddImageToStoryMenu({ imageId, stories, onAdded, children }: AddImageToStoryMenuProps) {
	const chatId = useChatId();
	const [isOpen, setIsOpen] = useState(false);
	const openStory = useOpenMentionedStory(useOpenStoryInSidePanel());
	const { mutate: addImage, isPending, error, reset } = useAddChatImageToStory();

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
		addImage(
			{ chatId, imageId, storyId: story.storyId },
			{
				onSuccess: (added) => {
					handleOpenChange(false);
					onAdded?.();
					openStory({ ...story, chatId: added.chatId, slug: added.storySlug });
				},
			},
		);
	};

	return (
		<DropdownMenu open={isOpen} onOpenChange={handleOpenChange}>
			<DropdownMenuTrigger asChild>{children}</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-64'>
				<DropdownMenuLabel className='text-xs font-normal text-muted-foreground'>
					Add image to
				</DropdownMenuLabel>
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
