import { DEFAULT_NUMBER_FORMAT_SETTINGS } from '@nao/shared/date';
import { useQuery } from '@tanstack/react-query';
import { createContext, useContext } from 'react';

import { trpc } from '@/main';

/** Set by pages that show a story of another project, so its locale wins over the viewer's project. */
export const NumberLocaleContext = createContext<string | undefined>(undefined);

/** Returns the number locale, falling back to `en-US` while the settings load. */
export function useNumberLocale(): string {
	return useNumberLocaleState().numberLocale;
}

/** `isReady` stays false until the settings answered, so nothing is built with the fallback locale. */
export function useNumberLocaleState(): { numberLocale: string; isReady: boolean } {
	const providedLocale = useContext(NumberLocaleContext);
	const settings = useQuery({
		...trpc.project.getDisplaySettings.queryOptions(),
		enabled: providedLocale === undefined,
	});

	if (providedLocale !== undefined) {
		return { numberLocale: providedLocale, isReady: true };
	}
	return {
		numberLocale: settings.data?.numberFormat?.locale ?? DEFAULT_NUMBER_FORMAT_SETTINGS.locale,
		isReady: !settings.isPending,
	};
}
