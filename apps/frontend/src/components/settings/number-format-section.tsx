import { formatChartValue } from '@nao/shared/chart-values';
import { DEFAULT_NUMBER_FORMAT_SETTINGS, NUMBER_LOCALE_PRESETS } from '@nao/shared/date';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCard } from '@/components/ui/settings-card';
import { trpc } from '@/main';

interface NumberFormatSectionProps {
	isAdmin: boolean;
}

const LOCALE_SELECT_ID = 'number-format-locale';
const SAMPLE_VALUE = 1234567.89;
const SAMPLE_VALUE_FORMAT = { d3_format: ',.2f' };

export function NumberFormatSection({ isAdmin }: NumberFormatSectionProps) {
	const queryClient = useQueryClient();
	const displaySettings = useQuery(trpc.project.getDisplaySettings.queryOptions());

	const updateDisplaySettings = useMutation(
		trpc.project.updateDisplaySettings.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({
					queryKey: trpc.project.getDisplaySettings.queryOptions().queryKey,
				});
			},
		}),
	);

	const locale = displaySettings.data?.numberFormat?.locale ?? DEFAULT_NUMBER_FORMAT_SETTINGS.locale;
	const localeOptions = buildLocaleOptions(locale);

	const handleLocaleChange = (nextLocale: string) => {
		updateDisplaySettings.mutate({ numberFormat: { locale: nextLocale } });
	};

	return (
		<SettingsCard
			title='Number format'
			description='Choose the decimal and thousands separators used for numbers in charts, tooltips and story exports for this project.'
		>
			<div className='grid gap-2'>
				<label htmlFor={LOCALE_SELECT_ID} className='text-sm font-medium text-foreground'>
					Format
				</label>
				<Select
					value={locale}
					onValueChange={handleLocaleChange}
					disabled={!isAdmin || updateDisplaySettings.isPending}
				>
					<SelectTrigger id={LOCALE_SELECT_ID} className='w-full'>
						<SelectValue>{formatLocaleLabel(locale)}</SelectValue>
					</SelectTrigger>
					<SelectContent>
						{localeOptions.map((option) => (
							<SelectItem key={option} value={option}>
								{formatLocaleLabel(option)}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			<div className='flex items-center justify-between rounded-md border bg-muted/40 px-3 py-2'>
				<span className='text-xs text-muted-foreground'>Preview</span>
				<span className='font-mono text-sm font-medium'>{formatSample(locale)}</span>
			</div>
		</SettingsCard>
	);
}

/** Keeps a locale set through `NAO_DEFAULT_NUMBER_LOCALE` selectable even when it is not one of the presets. */
function buildLocaleOptions(currentLocale: string): string[] {
	const presets: string[] = [...NUMBER_LOCALE_PRESETS];
	return presets.includes(currentLocale) ? presets : [currentLocale, ...presets];
}

function formatLocaleLabel(locale: string): string {
	return `${locale} (${formatSample(locale)})`;
}

function formatSample(locale: string): string {
	return formatChartValue(SAMPLE_VALUE, SAMPLE_VALUE_FORMAT, { locale });
}
