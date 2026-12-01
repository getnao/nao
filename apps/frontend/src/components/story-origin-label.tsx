import { useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { ChevronDown } from 'lucide-react';
import type { StoryOrigin } from '@nao/shared/types';
import type { RefObject } from 'react';

import { ChatListSection } from '@/components/chat-list-menu-section';
import { Button } from '@/components/ui/button';
import { DropdownMenu, DropdownMenuContent, DropdownMenuTrigger } from '@/components/ui/dropdown-menu';
import { useOpenStoryChat } from '@/hooks/use-open-story-chat';
import { useResizeObserver } from '@/hooks/use-resize-observer';
import { trpc } from '@/main';
import { cn } from '@/lib/utils';

type ChatOrigin = Extract<StoryOrigin, { via: 'chat' }>;

interface StoryOriginLabelProps {
	storyId: string;
	/** Receives the origin's description while the header has no room to show it, and null once it shows again. */
	onHiddenChange: (description: string | null) => void;
}

/**
 * Says where a story was first made, next to its title, in a header row that wraps what doesn't fit out of view.
 * A chat the viewer can open folds into "from ⌄" before the title is cut; any other origin keeps its text
 * and lets the title be cut first, then leaves the row when even that is not enough.
 */
export function StoryOriginLabel({ storyId, onHiddenChange }: StoryOriginLabelProps) {
	const { data: origin } = useQuery(trpc.story.getOrigin.queryOptions({ storyId }));
	const labelRef = useRef<HTMLSpanElement>(null);

	useReportHiddenWhenWrapped(labelRef, origin ? describeOrigin(origin) : null, onHiddenChange);

	if (!origin) {
		return null;
	}

	return (
		<span
			ref={labelRef}
			className={cn(
				'hidden items-center gap-1 text-sm text-muted-foreground md:flex',
				origin.via === 'chat' ? 'min-w-0 flex-1' : 'shrink-0 whitespace-nowrap',
			)}
		>
			{origin.via === 'chat' ? <FoldableChatOrigin storyId={storyId} origin={origin} /> : describeOrigin(origin)}
		</span>
	);
}

function FoldableChatOrigin({ storyId, origin }: { storyId: string; origin: ChatOrigin }) {
	const { openChat } = useOpenStoryChat(storyId);
	const slotRef = useRef<HTMLSpanElement>(null);
	const titleRef = useRef<HTMLSpanElement>(null);
	const [isFolded, setIsFolded] = useState(false);

	useResizeObserver(slotRef, (slot) => setIsFolded((titleRef.current?.scrollWidth ?? 0) > slot.clientWidth), [
		origin,
	]);

	return (
		<>
			<span className='shrink-0'>from</span>
			<span ref={slotRef} className='relative flex w-0 min-w-5 flex-1 items-center overflow-hidden'>
				<span ref={titleRef} className={cn('shrink-0 whitespace-nowrap', isFolded && 'invisible absolute')}>
					<button
						type='button'
						className='text-foreground underline decoration-border underline-offset-3 hover:decoration-foreground'
						onClick={() => openChat(origin.chatId)}
					>
						{origin.title}
					</button>
				</span>
				{isFolded && <ChatOriginMenu origin={origin} onOpenChat={openChat} />}
			</span>
		</>
	);
}

function ChatOriginMenu({ origin, onOpenChat }: { origin: ChatOrigin; onOpenChat: (chatId: string) => void }) {
	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button
					variant='ghost-muted'
					size='icon-xs'
					className='size-5 rounded-full hover:rounded-full'
					aria-label='Show where this story comes from'
				>
					<ChevronDown className='size-3.5' strokeWidth={2.25} />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='start' className='w-72'>
				<ChatListSection
					title='Origin chat'
					chats={[origin]}
					hasSeparator={false}
					hasCount={false}
					onOpen={onOpenChat}
				/>
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Tells the header when the label wrapped onto the row's hidden second line. */
function useReportHiddenWhenWrapped(
	labelRef: RefObject<HTMLElement | null>,
	description: string | null,
	onHiddenChange: (description: string | null) => void,
) {
	useEffect(() => {
		const label = labelRef.current;
		const row = label?.parentElement;
		if (!label || !row || !description) {
			return;
		}

		const observer = new ResizeObserver(() => onHiddenChange(isBelowRow(label, row) ? description : null));
		observer.observe(row);
		return () => {
			observer.disconnect();
			onHiddenChange(null);
		};
	}, [labelRef, description, onHiddenChange]);
}

function isBelowRow(label: HTMLElement, row: HTMLElement): boolean {
	const rowRect = row.getBoundingClientRect();
	return rowRect.height > 0 && label.getBoundingClientRect().top >= rowRect.bottom;
}

function describeOrigin(origin: StoryOrigin): string {
	switch (origin.via) {
		case 'chat':
			return `from ${origin.title}`;
		case 'deleted_chat':
			return 'from a deleted chat';
		case 'member_chat':
			return `from ${origin.ownerName}'s chat`;
		case 'mcp':
			return 'via MCP';
		case 'copy':
			return 'duplicated';
	}
}
