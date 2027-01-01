import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { Play, X } from 'lucide-react';

import { WrappedArtwork } from '@/wrapped/artwork';
import { useAppName } from '@/hooks/use-branding';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { createLocalStorage } from '@/lib/local-storage';
import { cn } from '@/lib/utils';
import { WRAPPED_YEAR } from '@/wrapped/utils';
import { trpc } from '@/main';

const dismissedStorage = createLocalStorage<boolean>(`wrapped-banner-dismissed-${WRAPPED_YEAR}`, false);

/** Invites the member to open their Wrapped from the home page, until they dismiss it for the year. */
export function WrappedHomeBanner({ className }: { className?: string }) {
	const availability = useQuery(trpc.wrapped.getAvailability.queryOptions());
	const appName = useAppName();
	const [isDismissed, setIsDismissed] = useLocalStorage(dismissedStorage);

	if (!availability.data?.hasDeck || isDismissed) {
		return null;
	}

	return (
		<div className={cn('group relative w-full max-w-3xl font-borna', className)}>
			<Link
				to='/analysed'
				className='relative flex min-h-28 items-center justify-between gap-3 overflow-hidden rounded-2xl px-5 py-5 pr-10 text-white shadow-md ring-1 ring-white/10 focus-visible:outline-2 focus-visible:outline-primary sm:pl-7 sm:pr-14'
			>
				<WrappedArtwork variant='banner' />
				<div className='relative min-w-0'>
					<span className='mb-2 block truncate text-xs font-medium text-white/90 sm:text-sm'>
						Your year with {appName} is ready
					</span>
					<span className='block text-2xl leading-none font-bold tracking-tight sm:text-4xl'>
						Analysed <em className='text-[#9cffe4]'>{WRAPPED_YEAR}</em>
					</span>
				</div>
				<span className='relative flex shrink-0 items-center gap-2 rounded-full bg-white p-3 text-sm font-medium text-[#14112f] shadow-lg transition-colors group-hover:bg-[#9cffe4] sm:px-5'>
					<Play className='size-3.5 fill-current' />
					<span className='max-sm:sr-only'>Play my year</span>
				</span>
			</Link>
			<button
				type='button'
				aria-label='Hide Analysed banner'
				onClick={() => setIsDismissed(true)}
				className='absolute right-1.5 top-1.5 flex size-7 items-center justify-center rounded-full bg-black/25 text-white transition-colors hover:bg-black/50'
			>
				<X className='size-3.5' />
			</button>
		</div>
	);
}
