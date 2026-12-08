import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { DEFAULT_SEMANTIC_LAYER_MODE, SEMANTIC_LAYER_MODES } from '@nao/shared/types';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { isSemanticLayerMode, SEMANTIC_LAYER_MODE_DETAILS } from '@/lib/semantic-layer';
import { trpc } from '@/main';

interface SettingsSemanticLayerProps {
	isAdmin: boolean;
}

const MODE_SELECT_ID = 'semantic-layer-mode';

export function SettingsSemanticLayer({ isAdmin }: SettingsSemanticLayerProps) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());

	const updateAgentSettings = useMutation(
		trpc.project.updateAgentSettings.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: trpc.project.getAgentSettings.queryOptions().queryKey });
			},
		}),
	);

	const isConfigured = agentSettings.data?.capabilities?.semanticLayer ?? false;
	const mode = agentSettings.data?.semanticLayer?.mode ?? DEFAULT_SEMANTIC_LAYER_MODE;

	const handleModeChange = (nextMode: string) => {
		if (isSemanticLayerMode(nextMode)) {
			updateAgentSettings.mutate({ semanticLayer: { mode: nextMode } });
		}
	};

	return (
		<SettingsCard
			title={t("Semantic layer")}
			description={t("Decide how the agent uses the dbt MetricFlow semantic layer declared in nao_config.yaml.")}
		>
			<SettingsControlRow
				id={MODE_SELECT_ID}
				label={t("Mode")}
				description={
					isConfigured ? (
						SEMANTIC_LAYER_MODE_DETAILS[mode].description
					) : (
						<><LocalizedText text={translateSettingsText("No semantic layer is declared in this project. Add a")} /><code><LocalizedText text={translateSettingsText("semantic_layer")} /></code><LocalizedText text={translateSettingsText("section to")} />{' '}
							<code><LocalizedText text={translateSettingsText("nao_config.yaml")} /></code><LocalizedText text={translateSettingsText("and run")} /><code><LocalizedText text={translateSettingsText("nao sync")} /></code><LocalizedText text={translateSettingsText("to enable it.")} /></>
					)
				}
				control={
					<Select
						value={mode}
						onValueChange={handleModeChange}
						disabled={!isAdmin || !isConfigured || updateAgentSettings.isPending}
					>
						<SelectTrigger id={MODE_SELECT_ID} className='w-48'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{SEMANTIC_LAYER_MODES.map((option) => (
								<SelectItem key={option} value={option}>
									{SEMANTIC_LAYER_MODE_DETAILS[option].label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				}
			/>
		</SettingsCard>
	);
}
