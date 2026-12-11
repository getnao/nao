import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useEffect, useState } from 'react';
import type { PostHog, PostHogConfig } from 'posthog-js';
import type { ReactNode } from 'react';
import { trpc } from '@/main';

const POSTHOG_OPTIONS: Partial<PostHogConfig> = {
	defaults: '2025-05-24',
	debug: import.meta.env.MODE === 'development',
	autocapture: false,
	capture_pageview: true,
	capture_heatmaps: false,
	capture_performance: false,
	capture_dead_clicks: false,
	capture_exceptions: false,
	disable_scroll_properties: true,
	disable_session_recording: true,
};

const PostHogClientContext = createContext<PostHog | undefined>(undefined);

/**
 * Loads and provides a PostHog client only when configured via environment variables.
 * The provider tree keeps the same shape once the config loads so the app below it is not remounted.
 */
export function PostHogProvider({ children }: { children: ReactNode }) {
	const { data: posthogConfig, isLoading } = useQuery(trpc.posthog.getConfig.queryOptions());
	const [client, setClient] = useState<PostHog | undefined>(undefined);

	useEffect(() => {
		if (isLoading) {
			return;
		}
		if (!posthogConfig?.isEnabled) {
			console.log('[Tracking] - Disabled');
			return;
		}
		let active = true;
		void import('posthog-js').then(({ default: posthogClient }) => {
			if (!active) {
				return;
			}
			if (!posthogClient.__loaded) {
				posthogClient.init(posthogConfig.key, { ...POSTHOG_OPTIONS, api_host: posthogConfig.host });
			}
			setClient(posthogClient);
		});
		return () => {
			active = false;
		};
	}, [posthogConfig, isLoading]);

	return <PostHogClientContext.Provider value={client}>{children}</PostHogClientContext.Provider>;
}

/**
 * Safe hook to get the PostHog client.
 * Use this instead of importing usePostHog from 'posthog-js/react' directly.
 */
export function usePostHog(): PostHog | undefined {
	return useContext(PostHogClientContext);
}
