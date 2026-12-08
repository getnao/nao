import { useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { Switch } from '@/components/ui/switch';
import { trpc } from '@/main';

interface SettingsWebSearchProps {
	isAdmin: boolean;
}

export function SettingsWebSearch({ isAdmin }: SettingsWebSearchProps) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());

	const updateAgentSettings = useMutation(
		trpc.project.updateAgentSettings.mutationOptions({
			onSuccess: () => {
				queryClient.invalidateQueries({
					queryKey: trpc.project.getAgentSettings.queryOptions().queryKey,
				});
			},
		}),
	);

	const webSearchEnabled = agentSettings.data?.webSearch?.enabled ?? false;

	const handleWebSearchChange = (enabled: boolean) => {
		updateAgentSettings.mutate({
			webSearch: { enabled, mode: 'provider' },
		});
	};

	return (
		<SettingsCard
			title={t("Web search")}
			description={t("Allow the agent to search the web for up-to-date information when answering questions.")}
		>
			<SettingsControlRow
				id='web-search'
				label={t("Enable web search")}
				description={t("Uses the model provider's built-in web search and fetch when available (OpenAI, Anthropic, Google).")}
				control={
					<Switch
						id='web-search'
						checked={webSearchEnabled}
						onCheckedChange={handleWebSearchChange}
						disabled={!isAdmin || updateAgentSettings.isPending}
					/>
				}
			/>
		</SettingsCard>
	);
}
