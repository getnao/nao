import { useQuery } from '@tanstack/react-query';
import { createFileRoute, useNavigate } from '@tanstack/react-router';
import { isLlmProvider } from '@nao/shared/types';
import type { LlmProvider } from '@nao/shared/types';
import type { ProviderToEdit } from '@/components/settings/llm-providers-section';
import type { TabBarItem } from '@/components/ui/tab-bar';

import { SettingsDecisionModels } from '@/components/settings/decision-models';
import { DefaultModelsSection } from '@/components/settings/default-models-section';
import { SettingsDbtCharts } from '@/components/settings/dbt-charts';
import { McpSettings } from '@/components/settings/display-mcp';
import { SettingsExcludeColumns } from '@/components/settings/exclude-columns';
import { SettingsExperimental } from '@/components/settings/experimental';
import { LlmProvidersSection } from '@/components/settings/llm-providers-section';
import { SavedPrompts } from '@/components/settings/saved-prompts';
import { SettingsSandboxSecrets } from '@/components/settings/sandbox-secrets';
import { SettingsDisplayMap } from '@/components/settings/display-map';
import { SettingsProjectMemory } from '@/components/settings/project-memory';
import { SettingsReadableSources } from '@/components/settings/readable-sources';
import { SettingsRequiredConversationFeedback } from '@/components/settings/required-conversation-feedback';
import { SettingsSemanticLayer } from '@/components/settings/semantic-layer';
import { SettingsSqlQueryTag } from '@/components/settings/sql-query-tag';
import { SettingsSqlWritePermissions } from '@/components/settings/sql-write-permissions';
import { SettingsTranscribe } from '@/components/settings/settings-transcribe';
import { SubagentModelSection } from '@/components/settings/subagent-model-section';
import { SettingsWebSearch } from '@/components/settings/web-search';
import { SettingsCard } from '@/components/ui/settings-card';
import { TabBar, TabPanel } from '@/components/ui/tab-bar';
import { useCustomStoriesEnabled } from '@/hooks/use-custom-stories-enabled';
import { usePermissions } from '@/hooks/use-permissions';
import { trpc } from '@/main';
import { useLocale } from '@/contexts/locale.provider';

type AgentTab = 'models' | 'decision-models' | 'tools' | 'sql' | 'mcp-servers';

type AgentSearch = {
	tab: AgentTab;
	provider?: LlmProvider;
	model?: string;
};

const tabs: TabBarItem<AgentTab>[] = [
	{ id: 'models', label: 'Models' },
	{ id: 'decision-models', label: 'Decision models' },
	{ id: 'tools', label: 'Capabilities' },
	{ id: 'sql', label: 'SQL' },
	{ id: 'mcp-servers', label: 'MCP servers' },
];

const tabIdBase = 'project-agent';

export const Route = createFileRoute('/_sidebar-layout/settings/project/agent')({
	staticData: {
		title: 'Agent',
	},
	validateSearch: (search: Record<string, unknown>): AgentSearch => ({
		tab: search.tab === 'memory' ? 'tools' : isAgentTab(search.tab) ? search.tab : 'models',
		provider: typeof search.provider === 'string' && isLlmProvider(search.provider) ? search.provider : undefined,
		model: typeof search.model === 'string' ? search.model : undefined,
	}),
	component: ProjectAgentPage,
});

function ProjectAgentPage() {
	const { t } = useLocale();
	const { tab, provider, model } = Route.useSearch();
	const navigate = useNavigate({ from: Route.fullPath });
	const { isAdmin } = usePermissions();
	const providerToEdit = provider ? { provider, modelId: model } : undefined;

	return (
		<>
			<TabBar
				tabs={tabs.map((item) => ({ ...item, label: t(item.label) }))}
				activeTab={tab}
				onTabChange={(nextTab) => {
					navigate({
						search: { tab: nextTab },
						replace: true,
					});
				}}
				idBase={tabIdBase}
				className='border-b'
			/>
			<TabPanel idBase={tabIdBase} tabId={tab} className='flex flex-col gap-12'>
				{tab === 'models' && (
					<ModelsSettings
						isAdmin={isAdmin}
						providerToEdit={providerToEdit}
						onProviderToEditOpened={() => navigate({ search: { tab }, replace: true })}
					/>
				)}
				{tab === 'decision-models' && <SettingsDecisionModels isAdmin={isAdmin} />}
				{tab === 'tools' && <ToolsSettings isAdmin={isAdmin} />}
				{tab === 'sql' && <SqlSettings isAdmin={isAdmin} />}
				{tab === 'mcp-servers' && <McpSettings isAdmin={isAdmin} />}
			</TabPanel>
		</>
	);
}

function ModelsSettings({
	isAdmin,
	providerToEdit,
	onProviderToEditOpened,
}: {
	isAdmin: boolean;
	providerToEdit?: ProviderToEdit;
	onProviderToEditOpened: () => void;
}) {
	const { t } = useLocale();
	const config = useQuery(trpc.system.getPublicConfig.queryOptions());
	const subagentsEnabled = config.data?.betaSubagentsEnabled === true;

	return (
		<>
			<SettingsCard
				title={t('LLM Configuration')}
				description={t('Configure the LLM providers for the agent in this project.')}
			>
				<LlmProvidersSection
					isAdmin={isAdmin}
					providerToEdit={providerToEdit}
					onProviderToEditOpened={onProviderToEditOpened}
				/>
			</SettingsCard>
			<DefaultModelsSection isAdmin={isAdmin} />
			{subagentsEnabled && <SubagentModelSection isAdmin={isAdmin} />}
			<SettingsTranscribe isAdmin={isAdmin} />
		</>
	);
}

function ToolsSettings({ isAdmin }: { isAdmin: boolean }) {
	const customStoriesEnabled = useCustomStoriesEnabled();

	return (
		<>
			<SettingsWebSearch isAdmin={isAdmin} />
			<SavedPrompts isAdmin={isAdmin} />
			{isAdmin && <SettingsProjectMemory />}
			<SettingsDisplayMap isAdmin={isAdmin} />
			{customStoriesEnabled && <SettingsReadableSources isAdmin={isAdmin} />}
			<SettingsDbtCharts isAdmin={isAdmin} />
			<SettingsExperimental isAdmin={isAdmin} />
			<SettingsSandboxSecrets />
			<SettingsRequiredConversationFeedback isAdmin={isAdmin} />
		</>
	);
}

function SqlSettings({ isAdmin }: { isAdmin: boolean }) {
	return (
		<>
			{isAdmin && <SettingsSqlQueryTag />}
			<SettingsSemanticLayer isAdmin={isAdmin} />
			<SettingsExcludeColumns isAdmin={isAdmin} />
			<SettingsSqlWritePermissions isAdmin={isAdmin} />
		</>
	);
}

function isAgentTab(value: unknown): value is AgentTab {
	return tabs.some((tab) => tab.id === value);
}
