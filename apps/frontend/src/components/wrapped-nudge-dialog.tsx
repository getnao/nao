import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight } from 'lucide-react';
import { useEffect, useState } from 'react';

import { ConfettiBurst } from '@/components/confetti-burst';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { useBranding } from '@/hooks/use-branding';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { cn } from '@/lib/utils';
import { WRAPPED_ASSETS, WRAPPED_YEAR, wrappedMediaFilter, wrappedNudgeSeenStorage } from '@/lib/wrapped';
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
	const branding = useBranding();
	const appName = (branding.enabled && branding.appName) || 'nao';
	const mediaFilter = wrappedMediaFilter(branding.enabled ? branding.brandColor : null);
	const messages = deck.data?.messages ?? 0;
	const firstName = deck.data?.firstName;

	return (
		<Dialog open={open} onOpenChange={(nextOpen) => !nextOpen && onClose()}>
			<DialogContent
				showCloseButton={false}
				className='overflow-hidden border-white/10 bg-[#0b0b0e] p-0 text-white sm:max-w-md'
			>
				<StoryFan filter={mediaFilter} />
				<div className='flex flex-col items-center px-8 pb-8 text-center'>
					<span
						className={cn(
							enterClass,
							'text-[10px] font-semibold uppercase tracking-[0.18em] text-white/60',
						)}
					>
						{appName} Wrapped {WRAPPED_YEAR}
					</span>
					<DialogHeader className='mt-3 items-center gap-2 text-center sm:text-center'>
						<DialogTitle
							className={cn(
								enterClass,
								'[animation-delay:80ms] font-borna text-3xl font-medium tracking-tight text-white',
							)}
						>
							{firstName ? `${firstName}, your year is ready` : 'Your year is ready'}
						</DialogTitle>
						<DialogDescription
							className={cn(enterClass, '[animation-delay:160ms] max-w-xs text-center text-white/65')}
						>
							Let’s celebrate your year with {appName}: your favourite data, your rhythm and your awards.
						</DialogDescription>
					</DialogHeader>
					<div
						className={cn(
							enterClass,
							'[animation-delay:260ms] relative my-7 flex h-24 flex-col items-center justify-center',
						)}
					>
						{messages > 0 && (
							<>
								<ConfettiBurst delayMs={COUNT_UP_DURATION_MS - 150} />
								<span className='relative font-borna text-6xl font-medium tracking-tight tabular-nums'>
									<CountUp to={messages} durationMs={COUNT_UP_DURATION_MS} />
								</span>
								<span className='relative mt-1 text-sm text-white/70'>
									messages sent to {appName} this year
								</span>
							</>
						)}
					</div>
					<Button
						asChild
						variant='primary-gradient'
						size='lg'
						className={cn(enterClass, '[animation-delay:380ms] group rounded-full px-8')}
					>
						<Link to='/wrapped' onClick={onClose}>
							Open my Wrapped
							<ArrowRight className='size-4 transition-transform group-hover:translate-x-0.5' />
						</Link>
					</Button>
					<button
						type='button'
						onClick={onClose}
						className={cn(
							enterClass,
							'[animation-delay:440ms] mt-3 text-xs text-white/50 transition-colors hover:text-white',
						)}
					>
						Maybe later
					</button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

const enterClass = 'animate-in fade-in-0 slide-in-from-bottom-2 fill-mode-both duration-500 motion-reduce:animate-none';

/** Three story tiles fanned out over the deck's cover light, like a stack of stories waiting to be opened. */
function StoryFan({ filter }: { filter?: string }) {
	const tiles = [
		{ name: 'bg-trails', className: '-translate-x-[70%] -rotate-12 scale-90 opacity-80' },
		{ name: 'bg-neon', className: 'translate-x-[70%] rotate-12 scale-90 opacity-80' },
		{ name: 'bg-cover', className: 'z-10', isVideo: true },
	];
	return (
		<div aria-hidden className='relative h-52 overflow-hidden'>
			<img
				src={`${WRAPPED_ASSETS}/bg-cover-land.jpg`}
				alt=''
				className='absolute inset-0 size-full object-cover opacity-60 blur-sm'
				style={filter ? { filter: `${filter} blur(4px)` } : undefined}
			/>
			<div className='absolute inset-0 bg-linear-to-b from-transparent via-[#0b0b0e]/30 to-[#0b0b0e]' />
			<div className='absolute inset-x-0 top-7 flex justify-center'>
				{tiles.map((tile) => (
					<div
						key={tile.name}
						className={cn(
							'absolute h-40 aspect-9/16 overflow-hidden rounded-xl shadow-2xl ring-1 ring-white/20',
							'animate-in fade-in-0 zoom-in-90 duration-700 fill-mode-both motion-reduce:animate-none',
							tile.className,
						)}
					>
						{tile.isVideo ? (
							<video
								className='size-full object-cover'
								style={{ filter }}
								src={`${WRAPPED_ASSETS}/${tile.name}.mp4`}
								poster={`${WRAPPED_ASSETS}/${tile.name}.jpg`}
								autoPlay={!prefersReducedMotion()}
								muted
								loop
								playsInline
							/>
						) : (
							<img
								src={`${WRAPPED_ASSETS}/${tile.name}.jpg`}
								alt=''
								className='size-full object-cover'
								style={{ filter }}
							/>
						)}
						{tile.isVideo && (
							<>
								<div className='absolute inset-x-1.5 top-1.5 flex gap-0.5'>
									{[0, 1, 2, 3].map((index) => (
										<span
											key={index}
											className={cn(
												'h-0.5 flex-1 rounded-full',
												index ? 'bg-white/35' : 'bg-white',
											)}
										/>
									))}
								</div>
								<span className='absolute inset-x-0 bottom-3 text-center font-borna text-xl font-medium'>
									{WRAPPED_YEAR}
								</span>
							</>
						)}
					</div>
				))}
			</div>
		</div>
	);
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
