import { useQuery } from '@tanstack/react-query';
import { useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { PostHog } from 'posthog-js';
import { Spinner } from '@/components/ui/spinner';
import { usePostHog } from '@/contexts/posthog.provider';
import { brandingAssetUrl, useBranding } from '@/hooks/use-branding';
import { wrappedNudgeSeenStorage } from '@/wrapped/utils';
import { trpc } from '@/main';

export interface WrappedSearch {
	member?: string;
	slide?: string;
}

/** `member` lets an org admin watch a member's Analysed from the settings, `slide` opens it on a slide id such as `chart`. */
export function parseWrappedSearch(search: Record<string, unknown>): WrappedSearch {
	return {
		...(typeof search.member === 'string' && { member: search.member }),
		...(typeof search.slide === 'string' && { slide: search.slide }),
	};
}

/** The deck is a standalone page (public/wrapped-deck) that asks for its data once loaded. */
const DECK_URL = '/wrapped-deck/index.html';

export function WrappedDeckPage({ member, slide }: WrappedSearch) {
	const own = useOwnDeck(!member);
	const memberDeck = useQuery({
		...trpc.wrapped.getMemberDeck.queryOptions({ userId: member ?? '' }, { staleTime: Infinity }),
		enabled: !!member,
	});
	const deck = member ? memberDeck : own.deck;
	const notice = member ? null : own.notice;
	const summary = useOwnSummary(!member && !!own.deck.data && !own.deck.data.summary);
	const frameRef = useRef<HTMLIFrameElement>(null);
	const [readyVersion, setReadyVersion] = useState(0);
	const brand = useDeckBrand();
	const close = useClose();

	useDeckMessage(frameRef, 'nao-wrapped:ready', () => setReadyVersion((version) => version + 1));
	useDeckMessage(frameRef, 'nao-wrapped:close', close);
	useCloseOnEscape(close);
	useDeckTracking(frameRef, !!member);

	useEffect(() => {
		if (!member) {
			wrappedNudgeSeenStorage.set(true);
		}
	}, [member]);

	const summaryData = summary.data;
	const deckData = settledData(deck);
	const initialDeck = useMemo(
		() => (deckData && summaryData && !deckData.summary ? { ...deckData, summary: summaryData } : deckData),
		[deckData, summaryData],
	);
	const isSummaryPending = summary.isEnabled && !summary.isSettled;

	useEffect(() => {
		if (readyVersion > 0 && initialDeck) {
			frameRef.current?.contentWindow?.postMessage(
				{ type: 'nao-wrapped:deck', deck: initialDeck, brand, summaryPending: isSummaryPending },
				window.location.origin,
			);
		}
	}, [readyVersion, initialDeck, brand, isSummaryPending]);

	useEffect(() => {
		if (readyVersion > 0 && summary.isEnabled && summary.isSettled) {
			frameRef.current?.contentWindow?.postMessage(
				{ type: 'nao-wrapped:summary', summary: summary.data },
				window.location.origin,
			);
		}
	}, [readyVersion, summary.isEnabled, summary.isSettled, summary.data]);

	const appName = brand?.appName || 'nao';
	const hasError = notice || deck.isError;
	const isReady = readyVersion > 0 && !!initialDeck;

	return (
		<div className='relative flex flex-1 flex-col items-center justify-center bg-[#090812] text-white'>
			{(hasError || !isReady) && (
				<button
					type='button'
					onClick={close}
					className='absolute left-4 top-4 z-10 flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-2 text-xs text-white/90 hover:bg-white/20'
				>
					<ArrowLeft className='size-3.5' />
					Back to {appName}
				</button>
			)}
			{hasError ? (
				<div role='alert' className='max-w-md px-6 text-center'>
					<h1 className='mb-3 font-borna text-3xl font-bold tracking-tight'>Analysed</h1>
					<p className='text-sm text-white/80'>
						{notice ?? `This Analysed could not be loaded: ${deck.error?.message}`}
					</p>
				</div>
			) : (
				<>
					{!isReady && (
						<div role='status' className='flex items-center gap-3 font-borna text-white/85'>
							<Spinner />
							Loading Analysed…
						</div>
					)}
					<iframe
						ref={frameRef}
						src={slide ? `${DECK_URL}?slide=${encodeURIComponent(slide)}` : DECK_URL}
						title={`${appName} Analysed`}
						className='absolute inset-0 size-full border-0'
						hidden={!isReady}
						allow='autoplay; clipboard-write; web-share'
					/>
				</>
			)}
		</div>
	);
}

/** The member's own deck, or why they cannot see one. */
function useOwnDeck(enabled: boolean) {
	const timeZone = browserTimeZone();
	const availability = useQuery({ ...trpc.wrapped.getAvailability.queryOptions(), enabled });
	const deck = useQuery({
		...trpc.wrapped.getDeck.queryOptions({ timeZone }, { staleTime: Infinity }),
		enabled: enabled && availability.data?.hasDeck === true,
	});
	const notice = availability.isError
		? `Analysed could not be loaded: ${availability.error.message}`
		: !availability.data
			? null
			: !availability.data.enabled
				? 'Analysed is turned off for your organization.'
				: !availability.data.hasDeck
					? 'You have no Analysed this year: it covers the members who used nao before this month.'
					: null;
	return { deck, notice };
}

/**
 * The closing card's text, written by the LLM while the member watches the deck. Null when it could not be written:
 * the deck keeps its template text.
 */
function useOwnSummary(enabled: boolean) {
	const summary = useQuery({
		...trpc.wrapped.getSummary.queryOptions({ timeZone: browserTimeZone() }, { staleTime: Infinity }),
		enabled,
		retry: false,
	});
	return {
		isEnabled: enabled,
		isSettled: !summary.isFetching && (summary.isSuccess || summary.isError),
		data: summary.isFetching ? null : (summary.data ?? null),
	};
}

function browserTimeZone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone;
}

/** The white-label look of the deck: its color, logo and app name replace nao's. */
function useDeckBrand() {
	const branding = useBranding();
	return useMemo(
		() =>
			branding.enabled
				? {
						color: branding.brandColor,
						logoUrl: branding.hasLogo ? brandingAssetUrl('logo', branding.updatedAt) : null,
						appName: branding.appName,
					}
				: null,
		[branding.enabled, branding.brandColor, branding.hasLogo, branding.updatedAt, branding.appName],
	);
}

/** Back to where the member opened their Wrapped from, or home when they landed on it directly. */
function useClose() {
	const router = useRouter();
	const navigate = useNavigate();
	const canGoBack = useCanGoBack();
	return useCallback(() => {
		if (canGoBack) {
			router.history.back();
		} else {
			void navigate({ to: '/' });
		}
	}, [canGoBack, router, navigate]);
}

/**
 * Counts the opens and the slides seen in PostHog; `as_admin` marks an admin watching a member's Wrapped.
 * PostHog loads lazily, so slides shown before it is ready are queued and sent once it is.
 */
function useDeckTracking(frameRef: React.RefObject<HTMLIFrameElement | null>, isAdminView: boolean) {
	const posthog = usePostHog();
	const pendingSlides = useRef<DeckSlideMessage[]>([]);

	useEffect(() => {
		if (!posthog) {
			return;
		}
		posthog.capture('wrapped_opened', { as_admin: isAdminView });
		pendingSlides.current.forEach((slide) => captureSlideView(posthog, slide, isAdminView));
		pendingSlides.current = [];
	}, [posthog, isAdminView]);

	useDeckMessage(frameRef, 'nao-wrapped:slide', (slide: DeckSlideMessage) => {
		if (posthog) {
			captureSlideView(posthog, slide, isAdminView);
		} else {
			pendingSlides.current.push(slide);
		}
	});
}

function captureSlideView(posthog: PostHog, slide: DeckSlideMessage, isAdminView: boolean) {
	posthog.capture('wrapped_slide_viewed', {
		slide_id: slide.id,
		slide_index: slide.index,
		slide_count: slide.count,
		as_admin: isAdminView,
	});
}

interface DeckSlideMessage {
	id: string;
	index: number;
	count: number;
}

function useDeckMessage<T>(
	frameRef: React.RefObject<HTMLIFrameElement | null>,
	type: string,
	onMessage: (data: T) => void,
) {
	const handlerRef = useRef(onMessage);
	handlerRef.current = onMessage;

	useEffect(() => {
		const listener = (event: MessageEvent) => {
			if (
				event.origin === window.location.origin &&
				event.source === frameRef.current?.contentWindow &&
				event.data?.type === type
			) {
				handlerRef.current(event.data);
			}
		};
		window.addEventListener('message', listener);
		return () => window.removeEventListener('message', listener);
	}, [frameRef, type]);
}

/** The deck sends Escape itself once it has focus; this covers the moments the page has it. */
function useCloseOnEscape(close: () => void) {
	useEffect(() => {
		const onKeyDown = (event: KeyboardEvent) => event.key === 'Escape' && close();
		window.addEventListener('keydown', onKeyDown);
		return () => window.removeEventListener('keydown', onKeyDown);
	}, [close]);
}

/** The deck keeps the first deck it is sent, so after an organization switch it waits for the refetch, not the cached one. */
function settledData<T>(query: { isFetching: boolean; data: T | undefined }): T | undefined {
	return query.isFetching ? undefined : query.data;
}
