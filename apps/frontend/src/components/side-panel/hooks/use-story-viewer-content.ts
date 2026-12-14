import { useEffect, useMemo, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import type { CustomStoryViewerAccess } from '@nao/shared/story-app';
import type { QueryDataMap } from '@/components/story-embeds';
import type { StoryDraft } from '@/lib/story.utils';
import { useThrottledValue } from '@/hooks/use-throttled-value';
import { pollWhileAutoFixing } from '@/lib/story-auto-fix';
import { trpc } from '@/main';

const STORY_STREAM_THROTTLE_INTERVAL_MS = 120;

interface UseStoryViewerContentParams {
	storySlug: string;
	resolvedStorySlug: string;
	chatId: string;
	draftStory: StoryDraft | null;
	currentVersion: { code: string } | undefined;
	storedTitle: string | undefined;
	isViewingLatest: boolean;
	isStoryInterrupted: boolean;
	isReadonlyMode?: boolean;
	readonlyAccess?: CustomStoryViewerAccess | null;
}

export const useStoryViewerContent = ({
	storySlug,
	resolvedStorySlug,
	chatId,
	draftStory,
	currentVersion,
	storedTitle,
	isViewingLatest,
	isStoryInterrupted,
	isReadonlyMode,
	readonlyAccess,
}: UseStoryViewerContentParams) => {
	const [isBridgingDraft, setIsBridgingDraft] = useState(false);
	const isStoryStreaming = Boolean(draftStory?.isStreaming);
	const wasStoryStreamingRef = useRef(isStoryStreaming);
	const bridgeBaselineCodeRef = useRef<string | undefined>(undefined);
	const committedCodeRef = useRef(currentVersion?.code);
	const viewedStorySlugRef = useRef(storySlug);
	const throttledDraftCode = useThrottledValue(draftStory?.code, STORY_STREAM_THROTTLE_INTERVAL_MS, isStoryStreaming);

	if (viewedStorySlugRef.current !== storySlug) {
		viewedStorySlugRef.current = storySlug;
		wasStoryStreamingRef.current = isStoryStreaming;
		bridgeBaselineCodeRef.current = undefined;
		committedCodeRef.current = currentVersion?.code;
		if (isBridgingDraft) {
			setIsBridgingDraft(false);
		}
	}

	useEffect(() => {
		if (wasStoryStreamingRef.current && !isStoryStreaming) {
			if (isViewingLatest && !isStoryInterrupted) {
				bridgeBaselineCodeRef.current = committedCodeRef.current;
				setIsBridgingDraft(true);
			} else {
				bridgeBaselineCodeRef.current = undefined;
				setIsBridgingDraft(false);
			}
		}
		wasStoryStreamingRef.current = isStoryStreaming;
		committedCodeRef.current = currentVersion?.code;
	}, [isStoryStreaming, isStoryInterrupted, isViewingLatest, currentVersion?.code]);

	useEffect(() => {
		if (!isBridgingDraft) {
			return;
		}
		const committedCaughtUp = Boolean(currentVersion && draftStory && currentVersion.code === draftStory.code);
		const committedChanged = Boolean(currentVersion && currentVersion.code !== bridgeBaselineCodeRef.current);
		if (!draftStory || !isViewingLatest || isStoryInterrupted || committedCaughtUp || committedChanged) {
			bridgeBaselineCodeRef.current = undefined;
			setIsBridgingDraft(false);
		}
	}, [isBridgingDraft, draftStory, currentVersion, isStoryInterrupted, isViewingLatest]);

	const hasStreamJustEnded = wasStoryStreamingRef.current && !isStoryStreaming;
	const shouldUseDraftStory = Boolean(
		isViewingLatest &&
		!isStoryInterrupted &&
		draftStory &&
		(draftStory.isStreaming || isBridgingDraft || hasStreamJustEnded || !currentVersion),
	);
	const canUseDraftFallback = isViewingLatest && !isStoryInterrupted && !currentVersion;

	const storyTitle = useMemo(
		() =>
			shouldUseDraftStory
				? (draftStory?.title ?? storedTitle ?? storySlug)
				: (storedTitle ?? (canUseDraftFallback ? draftStory?.title : undefined) ?? storySlug),
		[shouldUseDraftStory, draftStory?.title, storedTitle, storySlug, canUseDraftFallback],
	);

	const storyCode = useMemo(
		() =>
			shouldUseDraftStory
				? (throttledDraftCode ?? currentVersion?.code)
				: (currentVersion?.code ?? (canUseDraftFallback ? draftStory?.code : undefined)),
		[shouldUseDraftStory, throttledDraftCode, currentVersion?.code, canUseDraftFallback, draftStory?.code],
	);

	const latestStoryQuery = useQuery({
		...trpc.story.getLatest.queryOptions({ chatId, storySlug: resolvedStorySlug }),
		enabled: !isReadonlyMode,
		refetchInterval: pollWhileAutoFixing,
	});
	const queryData = latestStoryQuery.data?.queryData as QueryDataMap | null | undefined;
	const cachedAt = latestStoryQuery.data?.cachedAt as string | null | undefined;
	const lastRefreshFailure = latestStoryQuery.data?.lastRefreshFailure;
	const autoFix = latestStoryQuery.data?.autoFix;
	const needsRefresh = !isReadonlyMode && (latestStoryQuery.data?.needsRefresh ?? false);
	const readonlyThemeQuery = useQuery({
		...trpc.customStoryViewer.getTheme.queryOptions({
			access: readonlyAccess ?? { kind: 'replay', chatId },
			storySlug: resolvedStorySlug,
		}),
		enabled: Boolean(isReadonlyMode && readonlyAccess),
	});
	const projectThemeQuery = useQuery({
		...trpc.storyTheme.getActive.queryOptions(),
		enabled: !isReadonlyMode,
	});
	const theme =
		(isReadonlyMode ? readonlyThemeQuery.data : (latestStoryQuery.data?.theme ?? projectThemeQuery.data?.theme)) ??
		null;

	return {
		storyTitle,
		storyCode,
		isStreaming: shouldUseDraftStory && isStoryStreaming,
		queryData,
		cachedAt,
		lastRefreshFailure,
		autoFix,
		needsRefresh,
		theme,
		isLoading: latestStoryQuery.isLoading && storyCode === undefined,
		isSaved: Boolean(isReadonlyMode || latestStoryQuery.data),
	};
};
