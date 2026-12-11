import { useState } from 'react';
import type { CSSProperties } from 'react';
import type { BrandingState } from '@/hooks/use-branding';
import McpIcon from '@/components/icons/model-context-protocol.svg';
import NaoLogo from '@/components/icons/nao-logo.svg';
import { Favicon } from '@/components/ui/favicon';
import { useMcpContext } from '@/contexts/mcp';
import { brandingAssetUrl, useBranding } from '@/hooks/use-branding';
import { isNaoInternalMcpServer } from '@/lib/mcp';
import { cn } from '@/lib/utils';

export const McpServerIcon = ({ server, className }: { server?: string | null; className?: string }) => {
	if (isNaoInternalMcpServer(server)) {
		return <AppIcon className={className} />;
	}
	return <ExternalMcpServerIcon server={server} className={className} />;
};

const ExternalMcpServerIcon = ({ server, className }: { server?: string | null; className?: string }) => {
	const { servers } = useMcpContext();
	const url = server ? servers?.find((entry) => entry.name === server)?.url : undefined;

	return (
		<Favicon
			url={url}
			className={cn('shrink-0 rounded-[3px]', className)}
			fallback={<McpIcon className={cn('shrink-0', className)} />}
		/>
	);
};

/** The white-label favicon, then its logo, then the nao logo in the brand color; an image that fails to load falls through. */
const AppIcon = ({ className }: { className?: string }) => {
	const branding = useBranding();
	const [failedSources, setFailedSources] = useState<string[]>([]);
	const source = getBrandIconSources(branding).find((candidate) => !failedSources.includes(candidate));

	if (source) {
		return (
			<img
				src={source}
				alt=''
				className={cn('shrink-0 object-contain', className)}
				onError={() => setFailedSources((previous) => [...previous, source])}
			/>
		);
	}

	const brandColor = branding.enabled ? branding.brandColor : null;
	return (
		<NaoLogo
			className={cn('shrink-0', brandColor && '[&_stop]:[stop-color:var(--brand-logo)]', className)}
			style={brandColor ? ({ '--brand-logo': brandColor } as CSSProperties) : undefined}
		/>
	);
};

const getBrandIconSources = (branding: BrandingState): string[] => {
	if (!branding.enabled) {
		return [];
	}
	const assets = [branding.hasFavicon && 'favicon', branding.hasLogo && 'logo'] as const;
	return assets.filter((asset) => asset !== false).map((asset) => brandingAssetUrl(asset, branding.updatedAt));
};
