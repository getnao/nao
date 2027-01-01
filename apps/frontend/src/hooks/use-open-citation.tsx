import { useCallback } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CitationData } from '@nao/shared/types';
import type { Chat } from '@/queries/use-chat-query';
import type { ResolvedStory } from '@/hooks/use-mentioned-stories';
import { useOptionalSelectionContainers } from '@/contexts/text-selection';
import { isStoryOpen, useSidePanelActions } from '@/contexts/side-panel';
import { useChatId } from '@/hooks/use-chat-id';
import { useOpenMentionedStory } from '@/hooks/use-mentioned-stories';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { isCodeCitation } from '@/lib/citation-mention';
import { findQuotedRange } from '@/lib/selection-dom.utils';
import { requestCitedStoryElement } from '@/stores/cited-story-element';
import { requestCodeReveal } from '@/stores/code-reveal';
import { requestStoryHighlight } from '@/stores/story-highlight';
import { trpc } from '@/main';

/**
 * Shows what a citation points at: its story in the side panel, scrolled to the quoted text,
 * the cited element of a custom story outlined in its frame, or the cited lines in the story's code view.
 */
export function useOpenCitation() {
	const selectionContainers = useOptionalSelectionContainers();
	const sidePanel = useSidePanelActions();
	const chatId = useChatId();
	const questionStory = useQuickQuestionStory(chatId, !sidePanel.getState().isReplay);
	const openStoryInSidePanel = useCallback(
		(story: { chatId: string; slug: string }) =>
			sidePanel.open(<LazyStoryViewer chatId={story.chatId} storySlug={story.slug} />, story),
		[sidePanel],
	);
	const openQuestionStory = useOpenMentionedStory(openStoryInSidePanel);

	return useCallback(
		(citation: CitationData) => {
			const { start, end, text, storySlug, block } = citation;
			const storyChatId = citation.storyChatId ?? chatId;
			const panelState = sidePanel.getState();
			const pageContainer = selectionContainers?.pageContainerRef.current;
			const revealInQuestionStory = (story: ResolvedStory) => {
				if (!isStoryShown(story, panelState)) {
					openQuestionStory(story);
				}
				revealInStory(citation);
			};
			if (questionStory && isCitingQuestionStory(citation, questionStory)) {
				requestCitedStoryElement(citation);
				if (!block && pageContainer && isStoryPage(questionStory, panelState)) {
					showNowOrRetry(() => highlightQuoteIn([pageContainer], citation));
					return;
				}
				revealInQuestionStory(questionStory);
				return;
			}
			if (block || storySlug) {
				requestCitedStoryElement(citation);
			}
			const citedStory = storySlug && storyChatId ? { slug: storySlug, chatId: storyChatId } : null;
			if (block) {
				if (citedStory && !isStoryOpen(panelState, citedStory)) {
					sidePanel.open(
						<LazyStoryViewer chatId={citedStory.chatId} storySlug={citedStory.slug} />,
						citedStory,
					);
				}
				revealInStory(citation);
				return;
			}
			if (citedStory) {
				if (isStoryOpen(panelState, citedStory)) {
					showNowOrRetry(() => scrollToStoryText(start, end, text));
					return;
				}

				sidePanel.open(<LazyStoryViewer chatId={citedStory.chatId} storySlug={citedStory.slug} />, citedStory);
				retryUntilShown(() => scrollToStoryText(start, end, text));
				return;
			}

			const isQuoteShown = highlightQuoteIn(
				[
					selectionContainers?.containerRef.current,
					pageContainer,
					document.querySelector<HTMLElement>('[data-selection-container]'),
				],
				citation,
			);
			if (!isQuoteShown && questionStory && !storySlug) {
				requestCitedStoryElement(citation);
				revealInQuestionStory(questionStory);
			}
		},
		[selectionContainers, sidePanel, chatId, questionStory, openQuestionStory],
	);
}

/** The story a quick question is about: it lives in its own chat, not in the chat of the question. */
function useQuickQuestionStory(chatId: string | undefined, isEnabled: boolean): ResolvedStory | undefined {
	const questionStoryId = useQuery({
		...trpc.chat.get.queryOptions({ chatId: chatId ?? '' }),
		enabled: Boolean(chatId) && isEnabled,
		select: selectQuestionStoryId,
	}).data;
	return useQuery({
		...trpc.story.resolve.queryOptions({ storyId: questionStoryId ?? '' }),
		enabled: Boolean(questionStoryId),
		retry: false,
	}).data;
}

function selectQuestionStoryId(chat: Chat): string | undefined {
	return chat.forkMetadata?.type === 'story_question' ? chat.forkMetadata.id : undefined;
}

function isCitingQuestionStory({ storySlug, block }: CitationData, questionStory: ResolvedStory): boolean {
	return storySlug === questionStory.slug || (Boolean(block) && !storySlug);
}

type SidePanelState = Parameters<typeof isStoryOpen>[0] & { chatId: string | null };

/** On the story page, the quick question is asked beside the story itself. */
function isStoryPage(story: ResolvedStory, sidePanel: SidePanelState): boolean {
	return !sidePanel.chatId || sidePanel.chatId === story.chatId;
}

function isStoryShown(story: ResolvedStory, sidePanel: SidePanelState): boolean {
	return isStoryPage(story, sidePanel) || isStoryOpen(sidePanel, story);
}

function highlightQuoteIn(containers: (Element | null | undefined)[], { start, end, text }: CitationData): boolean {
	for (const container of new Set(containers)) {
		const range = container ? findQuotedRange(container, start, end, text) : null;
		if (range) {
			highlightRange(range);
			return true;
		}
	}
	return false;
}

function revealInStory(citation: CitationData) {
	if (isCodeCitation(citation)) {
		requestCodeReveal(citation);
		return;
	}
	if (citation.block) {
		requestStoryHighlight(citation);
		return;
	}
	retryUntilShown(() => scrollToStoryText(citation.start, citation.end, citation.text));
}

/** A quote of a tab not shown yet appears once its tab is selected, so it is searched again until then. */
function showNowOrRetry(show: () => boolean) {
	if (!show()) {
		retryUntilShown(show);
	}
}

function retryUntilShown(show: () => boolean) {
	let attempts = 0;
	const MAX_ATTEMPTS = 20;

	const tryScroll = () => {
		if (show()) {
			return;
		}
		attempts++;
		if (attempts < MAX_ATTEMPTS) {
			setTimeout(tryScroll, attempts < 5 ? 100 : 300);
		}
	};

	setTimeout(tryScroll, 100);
}

function scrollToStoryText(start: number, end: number, text: string): boolean {
	const container = document.querySelector('[data-story-content]');
	if (!container) {
		return false;
	}

	const range = findQuotedRange(container, start, end, text);
	if (!range) {
		return false;
	}

	highlightRange(range);
	return true;
}

function highlightRange(range: Range) {
	const ancestor = range.startContainer;
	const el = ancestor.nodeType === Node.TEXT_NODE ? ancestor.parentElement : (ancestor as Element);
	if (el) {
		scrollToElement(el);
	}

	const sel = window.getSelection();
	sel?.removeAllRanges();
	sel?.addRange(range);
	setTimeout(() => sel?.removeAllRanges(), 2000);
}

function scrollToElement(el: Element) {
	const scrollParent = findScrollParent(el);
	if (scrollParent) {
		const rect = el.getBoundingClientRect();
		const parentRect = scrollParent.getBoundingClientRect();
		scrollParent.scrollTo({
			top: scrollParent.scrollTop + (rect.top - parentRect.top) - parentRect.height / 2,
			behavior: 'smooth',
		});
		return;
	}
	el.scrollIntoView({ behavior: 'smooth', block: 'center' });
}

function findScrollParent(element: Element): Element | null {
	let current = element.parentElement;
	while (current) {
		const style = getComputedStyle(current);
		if (
			current.scrollHeight > current.clientHeight &&
			(style.overflowY === 'auto' || style.overflowY === 'scroll')
		) {
			return current;
		}
		current = current.parentElement;
	}
	return null;
}
