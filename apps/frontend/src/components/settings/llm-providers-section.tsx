import { PROVIDER_META } from '@nao/backend/provider-meta';
import { formatMicroUsd } from '@nao/shared/billing';
import { providerLabel, providerLabels } from '@nao/shared/types';
import { useQuery } from '@tanstack/react-query';
import { Plus } from 'lucide-react';
import { useEffect, useRef } from 'react';

import { LlmAccessModeSummary } from './llm-access-mode-control';
import { ProviderCard } from './llm-provider-card';
import { LlmProviderForm } from './llm-provider-form';
import type { LlmProvider, LlmProviderKind } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { LlmProviderIcon } from '@/components/ui/llm-provider-icon';
import { trpc } from '@/main';
import { usePermissions } from '@/hooks/use-permissions';
import { useLlmProviders } from '@/hooks/use-llm-providers';

export type ProviderToEdit = { provider: LlmProvider; modelId?: string };

interface LlmProvidersSectionProps {
	isAdmin: boolean;
	providerToEdit?: ProviderToEdit;
	onProviderToEditOpened?: () => void;
}

const managedModelIds = PROVIDER_META.nao.models.map((model) => model.id);

export function LlmProvidersSection({ isAdmin, providerToEdit, onProviderToEditOpened }: LlmProvidersSectionProps) {
	const { isOrgAdmin } = usePermissions();
	const managedCreditStatus = useQuery(trpc.account.getManagedCreditStatus.queryOptions());
	const managedCreditSummary = useQuery({
		...trpc.account.getCreditSummary.queryOptions(),
		enabled: isOrgAdmin,
	});
	const isSummaryOfProjectOrganization =
		managedCreditSummary.data?.organizationId === managedCreditStatus.data?.organization?.id;
	const projectCreditSummary = isSummaryOfProjectOrganization ? managedCreditSummary.data : undefined;
	const {
		projectConfigs,
		configProviders,
		envProviders,
		envBaseUrls,
		availableProvidersToAdd,
		takenConfigNames,
		unconfiguredEnvProviders,
		unconfiguredConfigProviders,
		currentModels,
		isLoaded,
		editingState,
		upsertPending,
		upsertError,
		deletePending,
		handleSubmit,
		handleCancel,
		handleEditConfig,
		handleOverrideConfigProvider,
		handleDeleteConfig,
		handleSelectProvider,
		handleConfigureEnvProvider,
		handleEditProvider,
		getModelDisplayName,
	} = useLlmProviders();
	const openedProviderKey = useRef<string>(undefined);

	useEffect(() => {
		const providerKey = providerToEdit && `${providerToEdit.provider}#${providerToEdit.modelId ?? ''}`;
		if (!providerToEdit || !isLoaded || !isAdmin || openedProviderKey.current === providerKey) {
			return;
		}
		openedProviderKey.current = providerKey;
		handleEditProvider(providerToEdit.provider, providerToEdit.modelId);
		onProviderToEditOpened?.();
	}, [providerToEdit, isLoaded, isAdmin, handleEditProvider, onProviderToEditOpened]);

	const projectConfigBadges = (config: (typeof projectConfigs)[number]) => {
		const badges: string[] = [];
		const hasOwnCredentials = !!(config.apiKeyPreview || config.credentialPreviews);
		if (config.credentialSource === 'env') {
			badges.push(envProviders.includes(config.provider) ? 'ENV' : 'ENV (missing)');
		} else if (envProviders.includes(config.provider)) {
			badges.push(hasOwnCredentials ? 'ENV (overridden)' : 'ENV');
		}
		if (configProviders.some((c) => c.provider === config.provider)) {
			badges.push('nao_config.yaml (overridden)');
		}
		return badges;
	};

	return (
		<div className='flex flex-col divide-y divide-border'>
			{isAdmin && <LlmAccessModeSummary />}

			{managedCreditStatus.data?.enabled && (
				<ProviderCard
					provider='nao'
					enabledModels={managedModelIds}
					status={
						projectCreditSummary
							? `Remaining credits: ${formatMicroUsd(projectCreditSummary.balanceMicroUsd)} of ${formatMicroUsd(projectCreditSummary.lifetimeCreditedMicroUsd)}.`
							: managedCreditStatus.data.hasCredits
								? 'Credits available.'
								: 'No credits remaining.'
					}
					linkStatusToWallet={isOrgAdmin}
					badges={['MANAGED']}
					isAdmin={isAdmin}
					isFormActive={!!editingState}
					getModelDisplayName={getModelDisplayName}
				/>
			)}

			{/* Unconfigured env providers */}
			{unconfiguredEnvProviders.map((provider) => {
				if (editingState?.isEditing && editingState.provider === provider) {
					return (
						<LlmProviderForm
							key={`env-${provider}`}
							provider={provider}
							isEditing={true}
							inheritedKeySource='env'
							initialName={editingState.configName}
							initialValues={editingState.initialValues}
							initialEditedModelId={editingState.focusedModelId}
							currentModels={currentModels}
							onSubmit={handleSubmit}
							onCancel={handleCancel}
							isPending={upsertPending}
							error={upsertError}
							title={`Configure ${providerLabel(provider)}`}
						/>
					);
				}
				return (
					<ProviderCard
						key={`env-${provider}`}
						provider={provider}
						badges={['ENV']}
						envBaseUrl={envBaseUrls[provider]}
						isAdmin={isAdmin}
						isFormActive={!!editingState}
						onEdit={() => handleConfigureEnvProvider(provider)}
						getModelDisplayName={getModelDisplayName}
					/>
				);
			})}

			{/* Providers declared in nao_config.yaml */}
			{unconfiguredConfigProviders.map((configProvider) => {
				if (editingState?.isEditing && editingState.provider === configProvider.provider) {
					return (
						<LlmProviderForm
							key={`config-${configProvider.provider}`}
							provider={configProvider.provider}
							isEditing={true}
							inheritedKeySource='config'
							initialName={editingState.configName}
							initialValues={editingState.initialValues}
							initialEditedModelId={editingState.focusedModelId}
							currentModels={currentModels}
							onSubmit={handleSubmit}
							onCancel={handleCancel}
							isPending={upsertPending}
							error={upsertError}
							title={`Override ${providerLabel(configProvider.provider)}`}
						/>
					);
				}
				return (
					<ProviderCard
						key={`config-${configProvider.provider}`}
						provider={configProvider.provider}
						apiKeyPreview={configProvider.apiKeyPreview}
						credentialPreviews={configProvider.credentialPreviews}
						baseUrl={configProvider.baseUrl}
						enabledModels={configProvider.enabledModels}
						badges={['nao_config.yaml']}
						isAdmin={isAdmin}
						isFormActive={!!editingState}
						onEdit={() => handleOverrideConfigProvider(configProvider)}
						getModelDisplayName={getModelDisplayName}
					/>
				);
			})}

			{/* Project configs */}
			{projectConfigs.map((config) => {
				const configName =
					config.credentialSource === 'env' ? config.name.replace(/ \(ENV\)$/, '') : config.name;
				if (editingState?.isEditing && editingState.configId === config.id) {
					return (
						<LlmProviderForm
							key={config.id}
							provider={config.provider}
							configId={config.id}
							isEditing={true}
							inheritedKeySource={editingState.inheritedKeySource}
							initialName={config.name}
							initialValues={editingState.initialValues}
							initialEditedModelId={editingState.focusedModelId}
							currentModels={currentModels}
							takenNames={takenConfigNames.filter((name) => name !== config.name)}
							onSubmit={handleSubmit}
							onCancel={handleCancel}
							isPending={upsertPending}
							error={upsertError}
							title={`Edit ${configName}`}
						/>
					);
				}
				return (
					<ProviderCard
						key={config.id}
						provider={config.provider}
						configId={config.id}
						name={configName}
						apiKeyPreview={config.apiKeyPreview}
						credentialPreviews={config.credentialPreviews}
						baseUrl={config.baseUrl}
						envBaseUrl={envBaseUrls[config.provider]}
						enabledModels={config.enabledModels}
						badges={projectConfigBadges(config)}
						isAdmin={isAdmin}
						isFormActive={!!editingState}
						onEdit={() => handleEditConfig(config)}
						onDelete={() => handleDeleteConfig(config.id)}
						isDeleting={deletePending}
						getModelDisplayName={getModelDisplayName}
					/>
				);
			})}

			{isAdmin && editingState && !editingState.isEditing && (
				<LlmProviderForm
					provider={editingState.provider}
					isEditing={false}
					inheritedKeySource={editingState.inheritedKeySource}
					initialName={editingState.configName}
					currentModels={currentModels}
					takenNames={takenConfigNames}
					onSubmit={handleSubmit}
					onCancel={handleCancel}
					isPending={upsertPending}
					error={upsertError}
					title={`Add ${providerLabel(editingState.provider)}`}
					showPlusIcon
				/>
			)}

			{isAdmin && !editingState && availableProvidersToAdd.length > 0 && (
				<AddProviderMenu providers={availableProvidersToAdd} onSelect={handleSelectProvider} />
			)}

			{projectConfigs.length === 0 &&
				unconfiguredEnvProviders.length === 0 &&
				unconfiguredConfigProviders.length === 0 &&
				availableProvidersToAdd.length === 0 && (
					<p className='p-4 text-sm text-muted-foreground'>
						{isAdmin
							? 'No providers configured. Add an API key above.'
							: 'No providers configured. Contact an admin to set up LLM providers.'}
					</p>
				)}
		</div>
	);
}

function AddProviderMenu({
	providers,
	onSelect,
}: {
	providers: readonly LlmProviderKind[];
	onSelect: (provider: LlmProviderKind) => void;
}) {
	return (
		<div className='p-2'>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button variant='ghost-muted' className='w-full justify-start px-2'>
						<Plus />
						Add provider
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align='start' className='max-h-80 w-56 overflow-y-auto'>
					{providers.map((provider) => (
						<DropdownMenuItem key={provider} onSelect={() => onSelect(provider)}>
							<LlmProviderIcon provider={provider} className='size-4' />
							{providerLabels[provider]}
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</div>
	);
}
