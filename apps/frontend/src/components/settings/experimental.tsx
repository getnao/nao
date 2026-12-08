import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { Switch } from '@/components/ui/switch';
import { trpc } from '@/main';

interface SettingsExperimentalProps {
	isAdmin: boolean;
}

export function SettingsExperimental({ isAdmin }: SettingsExperimentalProps) {
	const { t: translateSettingsText } = useLocale();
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

	const codemodeEnabled = agentSettings.data?.experimental?.codemode ?? true;
	const sandboxAvailable = agentSettings.data?.capabilities?.sandbox ?? true;
	const sandboxesEnabled = agentSettings.data?.experimental?.sandboxes ?? false;

	const handleCodemodeChange = (enabled: boolean) => {
		updateAgentSettings.mutate({
			experimental: {
				codemode: enabled,
			},
		});
	};

	const handleSandboxesChange = (enabled: boolean) => {
		updateAgentSettings.mutate({
			experimental: {
				sandboxes: enabled,
			},
		});
	};

	return (
		<SettingsCard
			title={t("Experimental")}
			description={t("Enable experimental features that are still in development. These features may be unstable or change without notice.")}
			divide
		>
			<SettingsControlRow
				id='codemode'
				label={t("Code mode")}
				description={t("Let the agent write JavaScript that runs in an isolated sandbox to combine several MCP tool calls in a single step, loop over results and filter them before they reach the conversation.")}
				control={
					<Switch
						id='codemode'
						checked={codemodeEnabled}
						onCheckedChange={handleCodemodeChange}
						disabled={!isAdmin || updateAgentSettings.isPending}
					/>
				}
			/>
			<SettingsControlRow
				id='sandboxes'
				label={t("Sandboxes")}
				description={
					<span><LocalizedText text={translateSettingsText("Allow the agent to use sandboxes to run code in a secure environment. Works with")} />{' '}
						<a
							href='https://github.com/boxlite-ai/boxlite'
							target='_blank'
							rel='noopener noreferrer'
							className='text-primary hover:text-primary/80 underline font-medium'
						><LocalizedText text={translateSettingsText("Boxlite")} /></a>
						.
						{!sandboxAvailable &&
							<LocalizedText text={translateSettingsText("The sandbox runtime is unavailable on this host. Install it with `nao chat --sandbox` on a supported host.")} />}
					</span>
				}
				control={
					<Switch
						id='sandboxes'
						checked={sandboxesEnabled}
						onCheckedChange={handleSandboxesChange}
						disabled={!isAdmin || !sandboxAvailable || updateAgentSettings.isPending}
					/>
				}
			/>
		</SettingsCard>
	);
}
