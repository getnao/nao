import { DEFAULT_NUMBER_FORMAT_SETTINGS } from '@nao/shared/date';
import { useQuery } from '@tanstack/react-query';

import { trpc } from '@/main';

/** Returns the project's number locale, falling back to `en-US` while the settings load. */
export function useNumberLocale(): string {
	const { data } = useQuery(trpc.project.getDisplaySettings.queryOptions());
	return data?.numberFormat?.locale ?? DEFAULT_NUMBER_FORMAT_SETTINGS.locale;
}
