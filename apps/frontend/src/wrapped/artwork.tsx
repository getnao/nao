import { useBranding } from '@/hooks/use-branding';
import { cn } from '@/lib/utils';
import { WRAPPED_ASSETS, wrappedMediaFilter } from '@/wrapped/utils';

const ribbonPositions = {
	banner: 'top-1/2 right-[-8%] w-[62%] min-w-56 -translate-y-1/2 -rotate-12',
	dialog: 'top-1/2 left-1/2 w-[122%] -translate-1/2 rotate-90',
	settings: 'top-1/2 right-[-9%] w-[60%] -translate-y-1/2 -rotate-12',
};

export function WrappedArtwork({ variant }: { variant: keyof typeof ribbonPositions }) {
	const branding = useBranding();
	const filter = wrappedMediaFilter(branding.enabled ? branding.brandColor : null);
	const showMark = variant === 'dialog' && !(branding.enabled && branding.hasLogo);

	return (
		<div
			aria-hidden
			className='pointer-events-none absolute inset-0 overflow-hidden bg-[#171236]'
			style={{ filter }}
		>
			<img src={`${WRAPPED_ASSETS}/bg-cover-land.jpg`} alt='' className='size-full object-cover opacity-50' />
			<img
				src={`${WRAPPED_ASSETS}/${showMark ? 'glass-mark' : 'prism'}.webp`}
				alt=''
				className={cn(
					'absolute max-w-none motion-safe:transition-transform motion-safe:duration-700 group-hover:scale-105',
					showMark ? 'inset-0 m-auto h-[68%] w-[68%] -rotate-6 object-contain' : ribbonPositions[variant],
				)}
			/>
			{variant !== 'dialog' && (
				<div className='absolute inset-0 bg-linear-to-r from-[#14112f] via-[#14112f]/80 to-transparent sm:via-transparent' />
			)}
		</div>
	);
}
