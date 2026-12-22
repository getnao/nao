/* @license Enterprise */

import NaoLogo from '@/components/icons/nao-full-logo.svg';
import { brandingAssetUrl, useBranding } from '@/hooks/use-branding';
import { cn } from '@/lib/utils';

/** The white-label logo when one is uploaded, else the nao logo tinted with the brand color. */
export function BrandLogo() {
	const branding = useBranding();
	const customColor = branding.enabled ? branding.brandColor : null;

	if (branding.enabled && branding.hasLogo) {
		return (
			<img
				src={brandingAssetUrl('logo', branding.updatedAt)}
				alt={branding.appName ?? 'Logo'}
				className='h-10 w-auto max-w-[180px] object-contain'
			/>
		);
	}

	return (
		<NaoLogo
			className={cn('w-20 h-auto text-foreground', customColor && '[&_stop]:[stop-color:var(--brand-logo)]')}
			style={customColor ? ({ '--brand-logo': customColor } as React.CSSProperties) : undefined}
		/>
	);
}
