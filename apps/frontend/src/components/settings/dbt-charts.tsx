import { useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';

import { BOARD_QUERY_KEY } from '@/components/dbt-charts-board';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { Switch } from '@/components/ui/switch';
import { trpc } from '@/main';

export function SettingsDbtCharts({ isAdmin }: { isAdmin: boolean }) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());

	const updateAgentSettings = useMutation(
		trpc.project.updateAgentSettings.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({ queryKey: trpc.project.getAgentSettings.queryOptions().queryKey });
				queryClient.invalidateQueries({ queryKey: trpc.dbtCharts.listBoardFiles.queryKey() });
				queryClient.invalidateQueries({ queryKey: [BOARD_QUERY_KEY] });
			},
		}),
	);

	const handleEnabledChange = (enabled: boolean) => {
		updateAgentSettings.mutate({ dbtChartsEnabled: enabled });
	};

	return (
		<SettingsCard
			title={t("dbt Charts")}
			description={t("Dashboards as code: a dbt Charts board is a YAML file of queries, charts and filters that renders live.")}
		>
			<SettingsControlRow
				id='dbt-charts'
				label={t("Enable dbt Charts")}
				description={t("The agent can write boards in stories and chats, and the boards of the project files are listed with the stories.")}
				control={
					<Switch
						id='dbt-charts'
						checked={agentSettings.data?.dbtChartsEnabled ?? false}
						onCheckedChange={handleEnabledChange}
						disabled={!isAdmin || updateAgentSettings.isPending}
					/>
				}
			/>
		</SettingsCard>
	);
}
