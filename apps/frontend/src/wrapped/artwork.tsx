import { useState } from 'react';

import { useBranding } from '@/hooks/use-branding';
import { cn } from '@/lib/utils';
import { WRAPPED_ASSETS, wrappedMediaFilter } from '@/wrapped/utils';

const ribbonPositions = {
	banner: 'top-1/2 right-[-8%] w-[62%] min-w-56 -translate-y-1/2 -rotate-12',
	settings: 'top-1/2 right-[-9%] w-[60%] -translate-y-1/2 -rotate-12',
};

export function WrappedArtwork({ variant }: { variant: keyof typeof ribbonPositions }) {
	const branding = useBranding();
	const filter = wrappedMediaFilter(branding.enabled ? branding.brandColor : null);

	return (
		<div
			aria-hidden
			className='pointer-events-none absolute inset-0 overflow-hidden bg-[#171236]'
			style={{ filter }}
		>
			<img src={`${WRAPPED_ASSETS}/bg-cover-land.jpg`} alt='' className='size-full object-cover opacity-50' />
			<img
				src={`${WRAPPED_ASSETS}/prism.webp`}
				alt=''
				className={cn(
					'absolute max-w-none motion-safe:transition-transform motion-safe:duration-700 group-hover:scale-105',
					ribbonPositions[variant],
				)}
			/>
			<div className='absolute inset-0 bg-linear-to-r from-[#14112f] via-[#14112f]/80 to-transparent sm:via-transparent' />
		</div>
	);
}

export function WrappedDialogArtwork({ logoUrl }: { logoUrl: string | null }) {
	return (
		<div
			aria-hidden
			className='pointer-events-none relative isolate flex h-[clamp(136px,28svh,232px)] items-center justify-center overflow-hidden'
		>
			<div
				className='absolute inset-0 mask-b-from-55% mask-b-to-100%'
				style={{
					background:
						'linear-gradient(140deg, color-mix(in srgb, var(--wrapped-brand) 42%, var(--wrapped-surface)), var(--wrapped-surface) 72%)',
				}}
			>
				<img
					src={`${WRAPPED_ASSETS}/bg-cover-land.jpg`}
					alt=''
					className='size-full object-cover opacity-45 mix-blend-luminosity'
				/>
				{logoUrl && (
					<img
						src={`${WRAPPED_ASSETS}/prism.webp`}
						alt=''
						className='absolute top-1/2 left-1/2 w-[120%] max-w-none -translate-1/2 rotate-[72deg] opacity-75 mix-blend-luminosity'
					/>
				)}
			</div>
			{logoUrl ? (
				<WrappedBrandLogo key={logoUrl} src={logoUrl} />
			) : (
				<img
					src={`${WRAPPED_ASSETS}/glass-mark.webp`}
					alt=''
					className='relative h-[64%] w-[62%] -rotate-6 object-contain'
				/>
			)}
		</div>
	);
}

function WrappedBrandLogo({ src }: { src: string }) {
	const [backing, setBacking] = useState<'light' | 'dark' | 'failed'>();
	if (backing === 'failed') {
		return null;
	}

	return (
		<img
			src={src}
			alt=''
			onLoad={(event) => setBacking(logoBacking(event.currentTarget))}
			onError={() => setBacking('failed')}
			className={cn(
				'relative h-[52%] w-auto max-w-[62%] rounded-3xl object-contain p-4 shadow-xl shadow-black/25 ring-1 ring-white/20',
				backing === 'dark' ? 'bg-[#121218]' : 'bg-white',
				!backing && 'opacity-0',
			)}
		/>
	);
}

/** White artwork on transparent pixels needs a dark backing; the brand color need not match the logo. */
function logoBacking(image: HTMLImageElement): 'light' | 'dark' {
	const canvas = document.createElement('canvas');
	canvas.width = canvas.height = 24;
	const context = canvas.getContext('2d');
	if (!context) {
		return 'light';
	}
	try {
		context.drawImage(image, 0, 0, 24, 24);
		const { data } = context.getImageData(0, 0, 24, 24);
		let brightness = 0;
		let weight = 0;
		for (let i = 0; i < data.length; i += 4) {
			const alpha = data[i + 3] / 255;
			brightness += alpha * (0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]);
			weight += alpha;
		}
		return weight < 24 * 24 && brightness > weight * 150 ? 'dark' : 'light';
	} catch {
		return 'light';
	}
}
