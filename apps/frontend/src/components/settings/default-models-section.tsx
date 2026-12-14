import {
	BACKGROUND_MODEL_CATEGORIES,
	BACKGROUND_MODEL_CATEGORY_DESCRIPTIONS,
	BACKGROUND_MODEL_CATEGORY_LABELS,
	setBackgroundModelForCategory,
	setBackgroundModelMode,
	setDefaultChatModel,
	setSingleBackgroundModel,
} from '@nao/shared';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight, Users } from 'lucide-react';
import { useState } from 'react';
import type { TrpcRouter } from '@nao/backend/trpc';
import type { BackgroundModelCategory, BackgroundModelMode, DefaultModelSettings } from '@nao/shared';
import type { LlmSelectedModel } from '@nao/shared/types';
import type { inferRouterOutputs } from '@trpc/server';
import type { ReactNode } from 'react';
import type { AvailableModel, ResolvedModel } from '@/components/settings/model-select-field';

import McpIcon from '@/components/icons/model-context-protocol.svg';
import { integrations } from '@/components/settings/integrations';
import { findModel, ModelSelectField } from '@/components/settings/model-select-field';
import { LlmProviderIcon } from '@/components/ui/llm-provider-icon';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { SettingsCard } from '@/components/ui/settings-card';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

type DefaultModelsData = inferRouterOutputs<TrpcRouter>['project']['getDefaultModels'];
type IntegrationModel = DefaultModelsData['integrations'][number];

interface DefaultModelsSectionProps {
	isAdmin: boolean;
}

export function DefaultModelsSection({ isAdmin }: DefaultModelsSectionProps) {
	const queryClient = useQueryClient();
	const { data } = useQuery(trpc.project.getDefaultModels.queryOptions());
	const invalidate = () =>
		Promise.all([
			queryClient.invalidateQueries({ queryKey: trpc.project.getDefaultModels.queryOptions().queryKey }),
			queryClient.invalidateQueries({ queryKey: trpc.project.getDefaultChatModel.queryOptions().queryKey }),
			queryClient.invalidateQueries({ queryKey: trpc.mcpEndpoint.getSettings.queryOptions().queryKey }),
			queryClient.invalidateQueries({ queryKey: trpc.project.getCurrent.queryOptions().queryKey }),
		]);
	const updateMutation = useMutation(trpc.project.updateDefaultModels.mutationOptions({ onSuccess: invalidate }));
	const updateIntegrationMutation = useMutation(
		trpc.project.updateIntegrationModel.mutationOptions({ onSuccess: invalidate }),
	);
	const updateMcpMutation = useMutation(trpc.mcpEndpoint.updateSettings.mutationOptions({ onSuccess: invalidate }));
	const resetPinsMutation = useMutation(
		trpc.project.resetPinnedChatModels.mutationOptions({ onSuccess: invalidate }),
	);

	const availableModels = (data?.availableModels ?? []) as AvailableModel[];
	const settings = data?.settings ?? null;
	const builtInDefaults = data?.builtInDefaults;
	const mode: BackgroundModelMode = settings?.mode ?? 'single';
	const disabled =
		!isAdmin ||
		updateMutation.isPending ||
		updateIntegrationMutation.isPending ||
		updateMcpMutation.isPending ||
		resetPinsMutation.isPending;
	const hasModels = availableModels.length > 0;
	const chatDefault = data?.chatModel ?? null;

	const save = (next: DefaultModelSettings) => updateMutation.mutate(next);

	const handleModeChange = (nextMode: BackgroundModelMode) => {
		if (nextMode !== mode) {
			save(setBackgroundModelMode(settings, nextMode));
		}
	};

	const handleIntegrationChange = (
		integration: IntegrationModel['integration'],
		selection: LlmSelectedModel | null,
	) => {
		updateIntegrationMutation.mutate({ integration, modelSelection: selection });
	};

	return (
		<SettingsCard
			title='Default models'
			description='Pick which models nao uses when nothing selects one explicitly. Every "nao default" shows the model it currently resolves to, so you can see what changes when you pick another one.'
		>
			{!hasModels ? (
				<p className='text-sm text-muted-foreground'>
					No models are available yet. Configure an LLM provider in the{' '}
					<span className='font-medium text-foreground'>LLM Configuration</span> section above.
				</p>
			) : (
				<div className='flex flex-col gap-8'>
					<SettingsGroup
						title='Chat & integrations'
						description='The model that answers users, in the chat and in every connected messaging tool.'
					>
						<ModelSelectField
							label='New chats'
							description='The model the chat picker starts on. Users can still switch models while chatting.'
							value={settings?.chat}
							defaultOption={{ label: 'nao default', model: builtInDefaults?.chat }}
							availableModels={availableModels}
							disabled={disabled}
							onChange={(selection) => save(setDefaultChatModel(settings, selection))}
						/>
						{chatDefault && (
							<ResetPinnedModels
								chatDefault={chatDefault}
								pinsResetAt={settings?.pinsResetAt}
								disabled={disabled}
								error={resetPinsMutation.error?.message}
								onReset={() => resetPinsMutation.mutateAsync()}
							/>
						)}
						{data?.integrations.map((integrationModel) => (
							<IntegrationModelField
								key={integrationModel.integration}
								integrationModel={integrationModel}
								chatDefault={chatDefault}
								availableModels={availableModels}
								disabled={disabled}
								onChange={(selection) =>
									handleIntegrationChange(integrationModel.integration, selection)
								}
							/>
						))}
						{data?.mcpEndpointEnabled && (
							<ModelSelectField
								icon={<McpIcon className='size-4' />}
								label={
									<Link
										to='/settings/project/integrations'
										search={{ tab: 'nao-mcp' }}
										className={SETTINGS_LINK_CLASS}
									>
										nao MCP · ask_nao
										<SettingsLinkArrow />
									</Link>
								}
								description='The model nao answers with when external AI clients ask through the nao MCP endpoint.'
								value={data.mcpSubAgentModel}
								unavailableWarning='The selected model is no longer offered to users. ask_nao falls back to another available model until you pick a new one.'
								defaultOption={{ label: 'Default chat model', model: chatDefault }}
								availableModels={availableModels}
								disabled={disabled}
								onChange={(selection) => updateMcpMutation.mutate({ subAgentModel: selection })}
							/>
						)}
					</SettingsGroup>

					<SettingsGroup
						title='Background tasks'
						description='Helpers that run without a user picking a model.'
					>
						<ModeToggle mode={mode} onChange={handleModeChange} disabled={disabled} />

						{mode === 'single' ? (
							<>
								<ModelSelectField
									label='Default for background tasks'
									description='Used for every background task listed below.'
									value={settings?.single}
									defaultOption={{ label: 'nao default', hint: 'a model per task' }}
									availableModels={availableModels}
									disabled={disabled}
									onChange={(selection) => save(setSingleBackgroundModel(settings, selection))}
								/>
								{!settings?.single && builtInDefaults && (
									<BuiltInTaskModels
										categories={builtInDefaults.categories}
										availableModels={availableModels}
									/>
								)}
							</>
						) : (
							<div className='flex flex-col gap-4'>
								{BACKGROUND_MODEL_CATEGORIES.map((category) => (
									<ModelSelectField
										key={category}
										label={BACKGROUND_MODEL_CATEGORY_LABELS[category]}
										description={BACKGROUND_MODEL_CATEGORY_DESCRIPTIONS[category]}
										value={settings?.categories?.[category]}
										defaultOption={{
											label: 'nao default',
											model: builtInDefaults?.categories[category],
										}}
										availableModels={availableModels}
										disabled={disabled}
										onChange={(selection) =>
											save(setBackgroundModelForCategory(settings, category, selection))
										}
									/>
								))}
							</div>
						)}
					</SettingsGroup>
				</div>
			)}
		</SettingsCard>
	);
}

function ResetPinnedModels({
	chatDefault,
	pinsResetAt,
	disabled,
	error,
	onReset,
}: {
	chatDefault: ResolvedModel;
	pinsResetAt: string | undefined;
	disabled: boolean;
	error: string | undefined;
	onReset: () => Promise<unknown>;
}) {
	const [isConfirmOpen, setIsConfirmOpen] = useState(false);

	const handleConfirm = async () => {
		try {
			await onReset();
			setIsConfirmOpen(false);
		} catch {
			// The dialog stays open and shows the mutation error.
		}
	};

	return (
		<div className='flex items-center justify-between gap-4 rounded-md border border-border bg-muted/30 px-3 py-2.5'>
			<div className='flex items-start gap-2.5'>
				<Users className='mt-0.5 size-4 shrink-0 text-muted-foreground' />
				<div className='grid gap-0.5'>
					<p className='text-sm text-foreground'>Users who picked a model by hand keep it</p>
					<p className='text-xs text-muted-foreground'>
						{pinsResetAt
							? `Everyone was last reset to Auto on ${new Date(pinsResetAt).toLocaleDateString()}.`
							: 'Reset them to Auto so they follow the default again.'}
					</p>
				</div>
			</div>
			<Button
				variant='outline'
				size='sm'
				className='shrink-0'
				disabled={disabled}
				onClick={() => setIsConfirmOpen(true)}
			>
				Reset everyone to Auto
			</Button>
			<ConfirmationDialog
				open={isConfirmOpen}
				onOpenChange={setIsConfirmOpen}
				title='Reset everyone to Auto?'
				description={`Users who picked a model by hand go back to Auto, which currently uses ${chatDefault.name}, and will follow future default changes. They can still pick another model afterwards.`}
				confirmLabel='Reset everyone'
				confirmVariant='default'
				onConfirm={handleConfirm}
				isPending={disabled}
				error={error}
			/>
		</div>
	);
}

function SettingsGroup({ title, description, children }: { title: string; description: string; children: ReactNode }) {
	return (
		<section className='flex flex-col gap-4'>
			<div className='grid gap-0.5'>
				<h4 className='text-sm font-semibold text-foreground'>{title}</h4>
				<p className='text-xs text-muted-foreground'>{description}</p>
			</div>
			{children}
		</section>
	);
}

const SETTINGS_LINK_CLASS = 'inline-flex items-center gap-1 hover:underline';

function SettingsLinkArrow() {
	return <ArrowUpRight className='size-3.5 text-muted-foreground' />;
}

function ModeToggle({
	mode,
	onChange,
	disabled,
}: {
	mode: BackgroundModelMode;
	onChange: (mode: BackgroundModelMode) => void;
	disabled: boolean;
}) {
	const options: { value: BackgroundModelMode; label: string }[] = [
		{ value: 'single', label: 'One default for everything' },
		{ value: 'perCategory', label: 'A model per task' },
	];

	return (
		<div className='inline-flex w-fit rounded-lg border border-border p-0.5'>
			{options.map((option) => (
				<button
					key={option.value}
					type='button'
					disabled={disabled}
					onClick={() => onChange(option.value)}
					className={cn(
						'px-3 py-1.5 text-sm font-medium rounded-md transition-colors',
						mode === option.value
							? 'bg-secondary text-foreground'
							: 'text-muted-foreground hover:text-foreground',
						disabled && 'cursor-not-allowed opacity-60',
					)}
				>
					{option.label}
				</button>
			))}
		</div>
	);
}

function IntegrationModelField({
	integrationModel,
	chatDefault,
	availableModels,
	disabled,
	onChange,
}: {
	integrationModel: IntegrationModel;
	chatDefault: ResolvedModel | null;
	availableModels: AvailableModel[];
	disabled: boolean;
	onChange: (selection: LlmSelectedModel | null) => void;
}) {
	const integration = integrations.find((candidate) => candidate.id === integrationModel.integration);
	if (!integration) {
		return null;
	}
	const Icon = integration.icon;

	return (
		<ModelSelectField
			icon={<Icon className='size-4' />}
			label={
				<Link
					to='/settings/project/integrations/$integrationId'
					params={{ integrationId: integration.id }}
					className={SETTINGS_LINK_CLASS}
				>
					{integration.name}
					<SettingsLinkArrow />
				</Link>
			}
			description={`The model used to answer questions asked in ${integration.name}.`}
			value={integrationModel.modelSelection}
			unavailableWarning={`The selected model is no longer offered to users. ${integration.name} keeps requesting it, so pick another model to keep answers reliable.`}
			defaultOption={{ label: 'Default chat model', model: chatDefault }}
			availableModels={availableModels}
			disabled={disabled}
			onChange={onChange}
		/>
	);
}

function BuiltInTaskModels({
	categories,
	availableModels,
}: {
	categories: Partial<Record<BackgroundModelCategory, ResolvedModel>>;
	availableModels: AvailableModel[];
}) {
	return (
		<dl className='grid grid-cols-[auto_1fr] gap-x-4 gap-y-1.5 rounded-md border border-border bg-muted/30 px-3 py-2.5 text-xs'>
			{BACKGROUND_MODEL_CATEGORIES.map((category) => {
				const model = categories[category];
				return (
					<div key={category} className='contents'>
						<dt className='text-muted-foreground'>{BACKGROUND_MODEL_CATEGORY_LABELS[category]}</dt>
						<dd className='flex items-center gap-1.5 text-foreground'>
							{model ? (
								<>
									<LlmProviderIcon
										provider={model.provider}
										baseUrl={findModel(availableModels, model)?.baseUrl ?? null}
										className='size-3.5'
									/>
									{model.name}
								</>
							) : (
								<span className='text-muted-foreground'>No model available</span>
							)}
						</dd>
					</div>
				);
			})}
		</dl>
	);
}
