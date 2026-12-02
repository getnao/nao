import { useQuery } from '@tanstack/react-query';
import { AtSign, ChevronDown, MessageCircle } from 'lucide-react';
import type { StoryOrigin } from '@nao/shared/types';
import type { LucideIcon } from 'lucide-react';

import { ChatListSection } from '@/components/chat-list-menu-section';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useIsMobile } from '@/hooks/use-is-mobile';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { useOpenStoryChat } from '@/hooks/use-open-story-chat';
import { useStartChatWithStories } from '@/hooks/use-start-chat-with-stories';
import { trpc } from '@/main';
import { requestAsk } from '@/stores/ask-bar';

export type StoryChatMode = 'edit' | 'ask' | 'mention';

export interface StoryChatControls {
	storyId: string | null;
	isOwner: boolean;
	canEdit?: boolean;
	/** False for project viewers and archived stories, which can only be read. */
	canChat: boolean;
}

const MODES: Record<StoryChatMode, { label: string; icon: LucideIcon }> = {
	edit: { label: 'Edit story', icon: MessageCircle },
	ask: { label: 'Ask story', icon: MessageCircle },
	mention: { label: 'Mention story', icon: AtSign },
};

export function StoryChatButton({ storyId, isOwner, canEdit = isOwner, canChat }: StoryChatControls) {
	const mode: StoryChatMode = canEdit ? 'edit' : 'ask';
	const actions = useStoryChatActions(storyId);
	const lists = useStoryChatLists(storyId, canChat);
	const isDisabled = !actions.isReady;

	useKeyboardShortcuts({
		'toggle-story-chat': canChat && !isDisabled ? () => actions.run(mode) : undefined,
	});

	if (!canChat || !storyId) {
		return null;
	}

	const { label, icon: Icon } = MODES[mode];

	return (
		<div className='flex h-7 items-center overflow-hidden rounded-full border bg-background'>
			<Button
				variant='ghost'
				size='sm'
				className='h-full gap-1.5 rounded-l-full rounded-r-none pr-2 text-xs'
				disabled={isDisabled}
				onClick={() => actions.run(mode)}
			>
				<Icon className='size-3.5 overflow-visible' strokeWidth={2.25} />
				<span>{label}</span>
			</Button>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						variant='ghost'
						size='sm'
						className='h-full rounded-l-none rounded-r-full border-l px-1.5'
						disabled={isDisabled}
						aria-label='More ways to talk to this story'
					>
						<ChevronDown className='size-3' strokeWidth={2.25} />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align='end' className='w-72'>
					<MentionItem onSelect={() => actions.run('mention')} />
					<StoryChatLists
						lists={lists}
						onOpenQuickQuestion={(chatId) => requestAsk({ chatId })}
						onOpenChat={actions.openChat}
					/>
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}

function MentionItem({ onSelect }: { onSelect: () => void }) {
	const { label, icon: Icon } = MODES.mention;
	return (
		<DropdownMenuItem onSelect={onSelect}>
			<span className='flex size-7 shrink-0 items-center justify-center rounded-md'>
				<Icon strokeWidth={2.25} />
			</span>
			<span className='flex min-w-0 flex-col items-start! gap-0.5!'>
				<span>{label}</span>
				<span className='font-normal text-muted-foreground'>Start a new chat about this story</span>
			</span>
		</DropdownMenuItem>
	);
}

function StoryChatLists({
	lists,
	onOpenQuickQuestion,
	onOpenChat,
}: {
	lists: ReturnType<typeof useStoryChatLists>;
	onOpenQuickQuestion: (chatId: string) => void;
	onOpenChat: (chatId: string) => void;
}) {
	const { origin, quickQuestions, mentioningChats } = lists;
	const originData = origin.data ?? null;

	return (
		<>
			{lists.isOriginInMenu && (
				<ChatListSection
					title='Original chat'
					chats={originData?.via === 'chat' ? [originData] : []}
					hasCount={false}
					unavailableReason={describeUnavailableOriginalChat(originData)}
					onOpen={onOpenChat}
				/>
			)}
			<ChatListSection
				title='Quick questions'
				query={quickQuestions}
				chats={quickQuestions.data ?? []}
				onOpen={onOpenQuickQuestion}
			/>
			<ChatListSection
				title='Mentions'
				query={mentioningChats}
				chats={mentioningChats.data?.chats ?? []}
				onOpen={onOpenChat}
			/>
		</>
	);
}

function describeUnavailableOriginalChat(origin: StoryOrigin | null): string | undefined {
	if (origin?.via === 'deleted_chat') {
		return 'This chat was deleted';
	}
	if (origin?.via === 'member_chat') {
		return `${origin.ownerName}'s chat`;
	}
	return undefined;
}

/** The header hides the story origin on mobile, so the menu lists the original chat there instead. */
function useStoryChatLists(storyId: string | null, canChat: boolean) {
	const enabled = canChat && Boolean(storyId);
	const isOriginInMenu = useIsMobile();
	const origin = useQuery({
		...trpc.story.getOrigin.queryOptions({ storyId: storyId ?? '' }),
		enabled: enabled && isOriginInMenu,
	});
	const quickQuestions = useQuery({
		...trpc.story.listQuickQuestions.queryOptions({ storyId: storyId ?? '' }),
		enabled,
	});
	const mentioningChats = useQuery({
		...trpc.story.listMentioningChats.queryOptions({ storyId: storyId ?? '' }),
		enabled,
	});
	return { isOriginInMenu, origin, quickQuestions, mentioningChats };
}

function useStoryChatActions(storyId: string | null) {
	const startChatWithStories = useStartChatWithStories();
	const { switchToStoryProject, openChat, isReady } = useOpenStoryChat(storyId);

	const run = async (mode: StoryChatMode) => {
		if (!storyId || !isReady) {
			return;
		}
		if (mode === 'mention') {
			await switchToStoryProject();
			startChatWithStories({ storyIds: [storyId], folderIds: [] });
			return;
		}
		requestAsk({ chatId: null, shouldHighlight: true });
	};

	return { run, openChat, isReady };
}
