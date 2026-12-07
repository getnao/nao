import { useQuery } from '@tanstack/react-query';
import { createContext, useContext, useMemo } from 'react';

import { DEFAULT_DATE_FORMAT_SETTINGS } from '@nao/shared/date';
import type { DateFormatSettings } from '@nao/shared/date';

import { trpc } from '@/main';

const DateFormatOverrideContext = createContext<DateFormatSettings | null>(null);

/** A page viewed without a project session, like a guest link, hands down the project's format it was given. */
export const DateFormatProvider = DateFormatOverrideContext.Provider;

/**
 * Returns the project's date format settings, falling back to the European
 * default while the query is loading or when no project is selected.
 */
export function useDateFormat(): DateFormatSettings {
	const override = useContext(DateFormatOverrideContext);
	const { data } = useQuery({ ...trpc.project.getDisplaySettings.queryOptions(), enabled: override === null });
	return useMemo(
		() => override ?? data?.dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS },
		[override, data?.dateFormat],
	);
}
