import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Play, X } from 'lucide-react';
import { useEffect, useState } from 'react';

import {
	Dialog,
	DialogClose,
	DialogContent,
	DialogDescription,
	DialogHeader,
	DialogTitle,
} from '@/components/ui/dialog';
import { WrappedDialogArtwork } from '@/wrapped/artwork';
import { brandingAssetUrl, DEFAULT_BRAND_COLOR, useAppName, useBranding } from '@/hooks/use-branding';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { WRAPPED_YEAR, wrappedNudgeSeenStorage } from '@/wrapped/utils';
import { trpc } from '@/main';

const OPEN_DELAY_MS = 1200;
const COUNT_UP_DURATION_MS = 1100;

/** Invites the member to open their Wrapped, once a year, until they open it or say later. */
export function WrappedNudgeDialogController() {
	const availability = useQuery(trpc.wrapped.getAvailability.queryOptions());
	const [isSeen, setIsSeen] = useLocalStorage(wrappedNudgeSeenStorage);
	const shouldOpen = availability.data?.hasDeck === true && !isSeen;
	const [open, setOpen] = useState(false);

	useEffect(() => {
		if (!shouldOpen) {
			return;
		}
		const timer = setTimeout(() => setOpen(true), OPEN_DELAY_MS);
		return () => clearTimeout(timer);
	}, [shouldOpen]);

	const close = () => {
		setOpen(false);
		setIsSeen(true);
	};

	return <WrappedNudgeDialog open={open && shouldOpen} onClose={close} />;
}

function WrappedNudgeDialog({ open, onClose }: { open: boolean; onClose: () => void }) {
	const timeZone = Intl.DateTimeFormat().resolvedOptions().timeZone;
	// The same query as the Wrapped page, so opening it right after needs no second computation.
	const deck = useQuery({
		...trpc.wrapped.getDeck.queryOptions({ timeZone }, { staleTime: Infinity }),
		enabled: open,
	});
	const appName = useAppName();
	const branding = useBranding();
	const brandColor = branding.enabled ? branding.brandColor : null;
	const logoUrl = branding.enabled && branding.hasLogo ? brandingAssetUrl('logo', branding.updatedAt) : null;
	const messages = deck.data?.messages ?? 0;
	const firstName = deck.data?.firstName;

	return (
		<Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
			<DialogContent
				className='max-h-[95svh] gap-0 overflow-x-hidden overflow-y-auto border-white/15 bg-[var(--wrapped-surface)] p-0 font-borna text-white shadow-2xl sm:max-w-[420px]'
				style={dialogColors(brandColor)}
				showCloseButton={false}
				overlayClassName='bg-black/55 backdrop-blur-sm'
				onOpenAutoFocus={(event) => {
					if (event.currentTarget instanceof HTMLElement) {
						event.preventDefault();
						event.currentTarget.focus({ preventScroll: true });
					}
				}}
			>
				<WrappedDialogArtwork logoUrl={logoUrl} />
				<div className='relative flex flex-col items-center px-7 pb-5 text-center'>
					<DialogHeader className='w-full items-center gap-3 text-center sm:text-center'>
						<DialogTitle className='text-[clamp(1.75rem,8vw,2.75rem)] leading-tight font-bold tracking-tight'>
							Analysed <em className='text-[color:var(--wrapped-accent)]'>{WRAPPED_YEAR}</em>
						</DialogTitle>
						<DialogDescription className='max-w-72 text-base leading-snug text-balance wrap-anywhere text-white/80'>
							{messages > 0 && (
								<>
									{firstName && firstName !== 'You' ? `${firstName}, you` : 'You'} sent{' '}
									<strong className='text-white tabular-nums'>
										<CountUp to={messages} durationMs={COUNT_UP_DURATION_MS} />
									</strong>{' '}
									{messages === 1 ? 'message' : 'messages'} to {appName}.{' '}
								</>
							)}
							See your favourite data, busiest days and chart personality.
						</DialogDescription>
					</DialogHeader>
					<Link
						to='/analysed'
						onClick={onClose}
						className='mt-7 flex h-12 w-full items-center justify-center gap-2 rounded-full bg-white font-medium text-[color:var(--wrapped-surface)] transition-colors hover:bg-[var(--wrapped-accent)]'
					>
						<Play className='size-4 fill-current' />
						Open my Analysed
					</Link>
					<button
						type='button'
						onClick={onClose}
						className='mt-2 px-4 py-2 text-sm text-white/70 hover:text-white'
					>
						Maybe later
					</button>
				</div>
				<DialogClose
					aria-label='Close'
					className='absolute top-4 right-4 rounded-full bg-black/45 p-2 text-white hover:bg-black/65'
				>
					<X className='size-4' />
				</DialogClose>
			</DialogContent>
		</Dialog>
	);
}

function dialogColors(color: string | null): Record<string, string> {
	const brand = color && /^#[\da-f]{6}$/i.test(color) ? color : null;
	return {
		'--wrapped-brand': brand ?? DEFAULT_BRAND_COLOR,
		'--wrapped-surface': brand ? `color-mix(in srgb, ${brand} 13%, #100f17)` : '#14112f',
		'--wrapped-accent': brand ? `color-mix(in srgb, ${brand} 40%, white)` : '#9cffe4',
	};
}

function CountUp({ to, durationMs }: { to: number; durationMs: number }) {
	const [value, setValue] = useState(prefersReducedMotion() ? to : 0);

	useEffect(() => {
		if (prefersReducedMotion()) {
			setValue(to);
			return;
		}
		let frame = 0;
		const start = performance.now();
		const tick = (now: number) => {
			const progress = Math.min((now - start) / durationMs, 1);
			setValue(Math.round(to * (1 - Math.pow(1 - progress, 3))));
			if (progress < 1) {
				frame = requestAnimationFrame(tick);
			}
		};
		frame = requestAnimationFrame(tick);
		return () => cancelAnimationFrame(frame);
	}, [to, durationMs]);

	return <>{value.toLocaleString('en-US')}</>;
}

function prefersReducedMotion(): boolean {
	return window.matchMedia('(prefers-reduced-motion: reduce)').matches;
}
