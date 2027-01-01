import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useStickToBottomContext } from 'use-stick-to-bottom';
import type { MessageGroup } from '@/types/ai';
import { getAttachmentRevealTargetIds } from '@/lib/ai';
import { useToolCallRevealRequest } from '@/stores/tool-call-reveal';

const GROUPS_PER_PAGE = 10;
const LOAD_AHEAD_MARGIN = '1000px 0px 0px 0px';

/**
 * Long chats mount their latest turns first and older ones as the reader scrolls up, so a chat of
 * hundreds of turns opens without rendering all of them. Must be used inside a `Conversation`.
 */
export function useRecentMessageGroups(groups: MessageGroup[], isEnabled = true) {
	const [shownCount, setShownCount] = useState(GROUPS_PER_PAGE);
	const [previousGroupCount, setPreviousGroupCount] = useState(groups.length);
	const [handledRevealId, setHandledRevealId] = useState<number>();
	const revealRequest = useToolCallRevealRequest();
	const { scrollRef, isAtBottom } = useStickToBottomContext();
	const olderGroupsSentinelRef = useRef<HTMLDivElement>(null);
	const distanceFromBottomRef = useRef<number | null>(null);

	if (groups.length !== previousGroupCount) {
		setPreviousGroupCount(groups.length);
		if (previousGroupCount > 0 && groups.length > previousGroupCount) {
			setShownCount((count) => count + groups.length - previousGroupCount);
		}
	}

	if (revealRequest && revealRequest.id !== handledRevealId) {
		setHandledRevealId(revealRequest.id);
		const revealedIndex = groups.findIndex((group) => hasRevealTarget(group, revealRequest.toolCallId));
		if (revealedIndex !== -1) {
			setShownCount((count) => Math.max(count, groups.length - revealedIndex));
		}
	}

	const firstShownIndex = isEnabled ? Math.max(0, groups.length - shownCount) : 0;
	const hasOlderGroups = firstShownIndex > 0;

	useEffect(() => {
		const sentinel = olderGroupsSentinelRef.current;
		const scrollElement = scrollRef.current;
		if (!hasOlderGroups || !sentinel || !scrollElement) {
			return;
		}
		const observer = new IntersectionObserver(
			([entry]) => {
				const canScroll = scrollElement.scrollHeight > scrollElement.clientHeight;
				if (entry.isIntersecting && (!isAtBottom || !canScroll)) {
					distanceFromBottomRef.current = scrollElement.scrollHeight - scrollElement.scrollTop;
					setShownCount((count) => count + GROUPS_PER_PAGE);
				}
			},
			{ root: scrollElement, rootMargin: LOAD_AHEAD_MARGIN },
		);
		observer.observe(sentinel);
		return () => observer.disconnect();
	}, [scrollRef, hasOlderGroups, isAtBottom, shownCount]);

	useLayoutEffect(() => {
		const scrollElement = scrollRef.current;
		const distanceFromBottom = distanceFromBottomRef.current;
		if (scrollElement && distanceFromBottom !== null) {
			scrollElement.scrollTop = scrollElement.scrollHeight - distanceFromBottom;
			distanceFromBottomRef.current = null;
		}
	}, [scrollRef, shownCount]);

	return { shownGroups: groups.slice(firstShownIndex), hasOlderGroups, olderGroupsSentinelRef };
}

function hasRevealTarget(group: MessageGroup, targetId: string): boolean {
	const messages = group.userMessage ? [group.userMessage, ...group.assistantMessages] : group.assistantMessages;
	return messages.some(
		(message) =>
			message.parts.some((part) => 'toolCallId' in part && part.toolCallId === targetId) ||
			getAttachmentRevealTargetIds(message).includes(targetId),
	);
}
