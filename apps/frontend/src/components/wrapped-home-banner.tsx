import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowRight, X } from 'lucide-react';

import { useBranding } from '@/hooks/use-branding';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { createLocalStorage } from '@/lib/local-storage';
import { cn } from '@/lib/utils';
import { WRAPPED_ASSETS, WRAPPED_YEAR, wrappedMediaFilter } from '@/lib/wrapped';
import { trpc } from '@/main';

const dismissedStorage = createLocalStorage<boolean>(`wrapped-banner-dismissed-${WRAPPED_YEAR}`, false);

/** Invites the member to open their Wrapped from the home page, until they dismiss it for the year. */
export function WrappedHomeBanner({ className }: { className?: string }) {
	const availability = useQuery(trpc.wrapped.getAvailability.queryOptions());
	const branding = useBranding();
	const [isDismissed, setIsDismissed] = useLocalStorage(dismissedStorage);

	if (!availability.data?.hasDeck || isDismissed) {
		return null;
	}

	const appName = (branding.enabled && branding.appName) || 'nao';
	const mediaFilter = wrappedMediaFilter(branding.enabled ? branding.brandColor : null);

	return (
		<div className={cn('group relative w-full max-w-3xl', className)}>
			<Link
				to='/wrapped'
				className={cn(
					'relative flex h-24 items-center gap-4 overflow-hidden rounded-2xl bg-[#0b0b0e] py-3 pl-3 pr-5 text-white',
					'shadow-[0_10px_40px_-18px_rgba(0,0,0,0.6)] ring-1 ring-white/10 transition-transform duration-300',
					'hover:-translate-y-0.5 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-primary/60',
				)}
			>
				<WrappedVideo name='bg-cover-land' filter={mediaFilter} className='absolute inset-0 opacity-70' />
				<div className='absolute inset-0 bg-linear-to-r from-black/10 via-black/30 to-black/60' />
				<div className='relative h-full aspect-9/16 shrink-0 overflow-hidden rounded-lg ring-1 ring-white/25 shadow-lg transition-transform duration-500 group-hover:-rotate-3 group-hover:scale-105'>
					<WrappedVideo name='bg-cover' filter={mediaFilter} className='absolute inset-0' />
					<div className='absolute inset-x-1 top-1 flex gap-0.5'>
						{[0, 1, 2].map((index) => (
							<span
								key={index}
								className={cn('h-px flex-1 rounded-full', index ? 'bg-white/35' : 'bg-white')}
							/>
						))}
					</div>
					<span className='absolute inset-x-0 bottom-1.5 text-center text-[9px] font-semibold tracking-wide'>
						{WRAPPED_YEAR}
					</span>
				</div>
				<div className='relative min-w-0 flex-1'>
					<span className='block text-[10px] font-semibold uppercase tracking-[0.18em] text-white/70'>
						{appName} Wrapped {WRAPPED_YEAR}
					</span>
					<span className='font-borna block truncate text-lg font-medium tracking-tight md:text-xl'>
						Your year with {appName} is ready
					</span>
					<span className='block truncate text-xs text-white/70'>
						Let’s celebrate your messages, favourite data and rhythm.
					</span>
				</div>
				<span className='relative flex shrink-0 items-center gap-1.5 rounded-full bg-white px-3.5 py-1.5 text-xs font-semibold text-black transition-colors group-hover:bg-white/90 max-sm:hidden'>
					Open
					<ArrowRight className='size-3.5' />
				</span>
			</Link>
			<button
				type='button'
				aria-label='Hide Wrapped banner'
				onClick={() => setIsDismissed(true)}
				className='absolute right-1.5 top-1.5 flex size-6 items-center justify-center rounded-full text-white/50 opacity-0 transition-opacity hover:bg-white/10 hover:text-white focus-visible:opacity-100 group-hover:opacity-100'
			>
				<X className='size-3.5' />
			</button>
		</div>
	);
}

function WrappedVideo({ name, filter, className }: { name: string; filter?: string; className?: string }) {
	return (
		<video
			className={cn('size-full object-cover', className)}
			style={{ filter }}
			src={`${WRAPPED_ASSETS}/${name}.mp4`}
			poster={`${WRAPPED_ASSETS}/${name}.jpg`}
			autoPlay={!window.matchMedia('(prefers-reduced-motion: reduce)').matches}
			muted
			loop
			playsInline
			aria-hidden
		/>
	);
}
