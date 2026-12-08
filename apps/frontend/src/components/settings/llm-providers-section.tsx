import { formatLocaleText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { LocalizedText } from '@/contexts/locale.provider';
import { PROVIDER_META } from '@nao/backend/provider-meta';
import { formatMicroUsd } from '@nao/shared/billing';
import { providerLabel, providerLabels } from '@nao/shared/types';
import { useQuery } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';

import { LlmAccessModeSummary } from './llm-access-mode-control';
import { ProviderCard } from './llm-provider-card';
import { LlmProviderForm } from './llm-provider-form';
import type { LlmProvider } from '@nao/shared/types';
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
	const { t: translateSettingsTemplate } = useLocale();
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
		<div className='grid gap-4'>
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
							title={formatLocaleText(translateSettingsTemplate, "Configure {0}", [providerLabel(provider)])}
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
							title={formatLocaleText(translateSettingsTemplate, "Override {0}", [providerLabel(configProvider.provider)])}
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
							title={formatLocaleText(translateSettingsTemplate, "Edit {0}", [configName])}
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

			{/* Add new config form */}
			{isAdmin && !editingState?.isEditing && (availableProvidersToAdd.length > 0 || editingState) && (
				<div className='flex flex-col gap-3 p-4 rounded-lg border border-dashed border-border'>
					{!editingState && availableProvidersToAdd.length > 0 && (
						<div className='grid gap-2'>
							<label className='text-sm font-medium text-foreground'><LocalizedText text={"Add Provider"} /></label>
							<div className='flex flex-wrap gap-2'>
								{availableProvidersToAdd.map((provider) => (
									<button
										key={provider}
										type='button'
										onClick={() => handleSelectProvider(provider)}
										className='px-4 py-2 rounded-md text-sm font-medium transition-all cursor-pointer bg-secondary text-muted-foreground hover:text-foreground'
									>
										{providerLabels[provider]}
									</button>
								))}
							</div>
						</div>
					)}

					{editingState && !editingState.isEditing && (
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
							title={formatLocaleText(translateSettingsTemplate, "Add {0}", [providerLabel(editingState.provider)])}
							showPlusIcon
							noWrapper
						/>
					)}
				</div>
			)}

			{projectConfigs.length === 0 &&
				unconfiguredEnvProviders.length === 0 &&
				unconfiguredConfigProviders.length === 0 &&
				availableProvidersToAdd.length === 0 && (
					<p className='text-sm text-muted-foreground'>
						{isAdmin
							? <LocalizedText text={"No providers configured. Add an API key above."} />
							: <LocalizedText text={"No providers configured. Contact an admin to set up LLM providers."} />}
					</p>
				)}
		</div>
	);
}
