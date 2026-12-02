/* @license Enterprise */

import { useQuery } from '@tanstack/react-query';

import { trpc } from '@/main';

export const DEFAULT_BRAND_COLOR = '#522bff';

export interface BrandingState {
	enabled: boolean;
	appName: string | null;
	tabTitle: string | null;
	brandColor: string | null;
	hasLogo: boolean;
	hasFavicon: boolean;
	updatedAt: number | null;
}

export function useBranding(): BrandingState {
	const { data } = useQuery({
		...trpc.branding.getPublic.queryOptions(),
		staleTime: 60_000,
	});
	return (
		data ?? {
			enabled: false,
			appName: null,
			tabTitle: null,
			brandColor: null,
			hasLogo: false,
			hasFavicon: false,
			updatedAt: null,
		}
	);
}

/** The name the app goes by: the white-label name when one is set, nao otherwise. */
export function useAppName(): string {
	const branding = useBranding();
	return (branding.enabled && branding.appName) || 'nao';
}

export function brandingAssetUrl(kind: 'logo' | 'favicon', version: number | null): string {
	const v = version ?? 0;
	return `/branding/${kind}?v=${v}`;
}
