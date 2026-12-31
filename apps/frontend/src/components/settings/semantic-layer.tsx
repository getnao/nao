import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { defaultSemanticLayerMode, POWERBI_SEMANTIC_LAYER, SEMANTIC_LAYER_MODES } from '@nao/shared/types';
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
	const semanticLayerType = agentSettings.data?.capabilities?.semanticLayerType;
	const mode = agentSettings.data?.semanticLayer?.mode ?? defaultSemanticLayerMode(semanticLayerType);

	const handleModeChange = (nextMode: string) => {
		if (isSemanticLayerMode(nextMode)) {
			updateAgentSettings.mutate({ semanticLayer: { mode: nextMode } });
		}
	};

	return (
		<SettingsCard
			title='Semantic layer'
			description={
				semanticLayerType === POWERBI_SEMANTIC_LAYER
					? 'Let nao translate the DAX measures of your Power BI models to SQL with fixed rules, so the same measure always gives the same formula. Measures nao cannot translate stay readable as context.'
					: 'Decide how the agent uses the semantic layer declared in nao_config.yaml.'
			}
		>
			<SettingsControlRow
				id={MODE_SELECT_ID}
				label='Mode'
				description={
					isConfigured ? (
						SEMANTIC_LAYER_MODE_DETAILS[mode].description
					) : (
						<>
							No semantic layer is declared in this project. Add a <code>semantic_layer</code> section, or
							Power BI <code>semantic_models</code>, to <code>nao_config.yaml</code> and run{' '}
							<code>nao sync</code> to enable it.
						</>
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
