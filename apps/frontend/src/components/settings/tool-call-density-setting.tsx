import type { ToolCallDensity } from '@nao/shared/types';

import { ToolCallDensitySlider } from '@/components/settings/tool-call-density-slider';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { useLocale } from '@/contexts/locale.provider';

export function ToolCallDensitySetting({
	value,
	onValueChange,
	canChange,
	isLoading,
}: {
	value: ToolCallDensity;
	onValueChange: (value: ToolCallDensity) => void;
	canChange: boolean;
	isLoading: boolean;
}) {
	const { t } = useLocale();
	return (
		<SettingsControlRow
			label={t('Tool Call Density')}
			description={
				isLoading
					? t('Loading setting...')
					: canChange
						? t('Adjust how much detail is shown for tool calls.')
						: t('Managed by your user group.')
			}
			control={
				<ToolCallDensitySlider value={value} onValueChange={onValueChange} disabled={!canChange || isLoading} />
			}
		/>
	);
}
