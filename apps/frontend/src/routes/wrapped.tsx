import { useQuery } from '@tanstack/react-query';
import { createFileRoute, useCanGoBack, useNavigate, useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Spinner } from '@/components/ui/spinner';
import { brandingAssetUrl, useBranding } from '@/hooks/use-branding';
import { wrappedNudgeSeenStorage } from '@/lib/wrapped';
import { trpc } from '@/main';

/** The deck is a standalone page (public/wrapped-deck) that asks for its data once loaded. */
const DECK_URL = '/wrapped-deck/index.html';

export const Route = createFileRoute('/wrapped')({
	/** `member` lets an org admin watch a member's Wrapped from the settings, `slide` opens it on a slide id such as `chart`. */
	validateSearch: (search: Record<string, unknown>): { member?: string; slide?: string } => ({
		...(typeof search.member === 'string' && { member: search.member }),
		...(typeof search.slide === 'string' && { slide: search.slide }),
	}),
	component: WrappedPage,
});

function WrappedPage() {
	const { member, slide } = Route.useSearch();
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
	useEffect(() => {
		// The deck sends Escape itself once it has focus; this covers the moments the page has it.
		const onKeyDown = (event: KeyboardEvent) => event.key === 'Escape' && close();
		window.addEventListener('keydown', onKeyDown);
		return () => window.removeEventListener('keydown', onKeyDown);
	}, [close]);

	useEffect(() => {
		// Whoever opened their Wrapped needs no more invitation to.
		if (!member) {
			wrappedNudgeSeenStorage.set(true);
		}
	}, [member]);

	const summaryData = summary.data;
	// The deck takes the first one it is sent: after an organization switch, wait for the refetch, not the cached deck.
	const deckData = deck.isFetching ? undefined : deck.data;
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

	return (
		<div className='relative flex-1 bg-[#0b0b0e]'>
			<button
				type='button'
				onClick={close}
				className='absolute left-4 top-4 z-10 flex items-center gap-1.5 rounded-full bg-white/10 px-3 py-1.5 text-xs text-white/80 backdrop-blur hover:bg-white/20 hover:text-white'
			>
				<ArrowLeft className='size-3.5' />
				Back to {appName}
			</button>
			{notice || deck.isError ? (
				<div className='flex h-full items-center justify-center text-sm text-white/70'>
					{notice ?? `This Wrapped could not be loaded: ${deck.error?.message}`}
				</div>
			) : (
				<>
					{!deckData && (
						<div className='absolute inset-0 flex items-center justify-center'>
							<Spinner />
						</div>
					)}
					<iframe
						ref={frameRef}
						src={slide ? `${DECK_URL}?slide=${encodeURIComponent(slide)}` : DECK_URL}
						title='Your nao Wrapped'
						className='size-full border-0'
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
		? `Wrapped could not be loaded: ${availability.error.message}`
		: !availability.data
			? null
			: !availability.data.enabled
				? 'Wrapped is turned off for your organization.'
				: !availability.data.hasDeck
					? 'You have no Wrapped this year: it covers the members who used nao before this month.'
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

function useDeckMessage(frameRef: React.RefObject<HTMLIFrameElement | null>, type: string, onMessage: () => void) {
	const handlerRef = useRef(onMessage);
	handlerRef.current = onMessage;

	useEffect(() => {
		const listener = (event: MessageEvent) => {
			if (
				event.origin === window.location.origin &&
				event.source === frameRef.current?.contentWindow &&
				event.data?.type === type
			) {
				handlerRef.current();
			}
		};
		window.addEventListener('message', listener);
		return () => window.removeEventListener('message', listener);
	}, [frameRef, type]);
}
