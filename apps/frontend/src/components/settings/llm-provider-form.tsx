import { getDefaultModelId, getModelParameterSpec, getProviderAuth, PROVIDER_META } from '@nao/backend/provider-meta';
import { providerKind, providerLabels } from '@nao/shared/types';
import { useForm } from '@tanstack/react-form';
import { Check, ChevronDown, MoreHorizontal, Plus, TriangleAlert, X } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import { CustomModelDialog } from './custom-model-dialog';
import { ProviderIconTile } from './llm-provider-card';
import { DatabricksServingEndpoints } from './databricks-serving-endpoints';
import { ModelParametersDialog } from './model-parameters-dialog';
import { applySavedModelSettings } from './model-settings-overrides';
import type { LlmProvider } from '@nao/shared/types';
import type { CustomModelMetadata, ModelSettingsMap } from '@nao/backend/llm';
import { Input } from '@/components/ui/input';
import { FormError, PasswordField, TextareaField, TextField } from '@/components/ui/form-fields';
import { Button } from '@/components/ui/button';

/** Where credentials already come from when the UI is only layering settings on top. */
export type InheritedKeySource = 'env' | 'config' | 'decision';

const INHERITED_KEY_LABELS: Record<InheritedKeySource, string> = {
	env: 'env',
	config: 'nao_config.yaml',
	decision: 'Decision models',
};

const MODEL_CHIP_CLASS = 'rounded-md border text-sm transition-colors cursor-pointer';
const ENABLED_MODEL_CHIP_CLASS = 'border-primary/40 bg-primary/10 text-primary';
const DISABLED_MODEL_CHIP_CLASS =
	'border-border bg-background text-muted-foreground hover:border-foreground/20 hover:text-foreground';
const MODEL_CHIP_ACTION_CLASS = 'ml-1 p-0.5 rounded hover:bg-primary/15 transition-colors cursor-pointer';

export interface LlmProviderFormProps {
	provider: LlmProvider;
	configId?: string;
	isEditing: boolean;
	inheritedKeySource: InheritedKeySource | null;
	initialName?: string;
	initialValues?: {
		enabledModels: string[];
		customModels: CustomModelMetadata[];
		modelSettings: ModelSettingsMap;
		baseUrl: string;
	};
	/** Model whose settings dialog opens as soon as the form is shown. */
	initialEditedModelId?: string;
	currentModels: readonly { id: string; name: string; default?: boolean }[];
	takenNames?: readonly string[];
	onSubmit: (values: {
		apiKey?: string;
		credentials?: Record<string, string>;
		name?: string;
		enabledModels: string[];
		customModels: CustomModelMetadata[];
		modelSettings: ModelSettingsMap;
		baseUrl?: string;
	}) => Promise<void>;
	onCancel: () => void;
	isPending: boolean;
	error: { message: string } | null;
	title: string;
	showPlusIcon?: boolean;
}

export function LlmProviderForm({
	provider,
	configId,
	isEditing,
	inheritedKeySource,
	initialName,
	initialValues,
	initialEditedModelId,
	currentModels,
	takenNames = [],
	onSubmit,
	onCancel,
	isPending,
	error,
	title,
	showPlusIcon = false,
}: LlmProviderFormProps) {
	const [showAdvanced, setShowAdvanced] = useState(!!initialValues?.baseUrl);
	const [customModelInput, setCustomModelInput] = useState('');
	const isCustomModel = (modelId: string) => !currentModels.some((m) => m.id === modelId);
	const supportsModelParameters = (modelId: string) => getModelParameterSpec(provider, modelId).length > 0;
	function resolveEditingCustomModelId(modelId: string | undefined): string | null {
		return modelId && isCustomModel(modelId) ? modelId : null;
	}
	function resolveEditingModelParamsId(modelId: string | undefined): string | null {
		return modelId && !isCustomModel(modelId) && supportsModelParameters(modelId) ? modelId : null;
	}
	const [editingCustomModelId, setEditingCustomModelId] = useState<string | null>(() =>
		resolveEditingCustomModelId(initialEditedModelId),
	);
	const [editingModelParamsId, setEditingModelParamsId] = useState<string | null>(() =>
		resolveEditingModelParamsId(initialEditedModelId),
	);
	const [focusedModelId, setFocusedModelId] = useState(initialEditedModelId);
	if (initialEditedModelId !== focusedModelId) {
		setFocusedModelId(initialEditedModelId);
		setEditingCustomModelId(resolveEditingCustomModelId(initialEditedModelId));
		setEditingModelParamsId(resolveEditingModelParamsId(initialEditedModelId));
	}
	const containerRef = useRef<HTMLDivElement>(null);

	useEffect(() => {
		if (initialEditedModelId) {
			containerRef.current?.scrollIntoView({ block: 'center' });
		}
	}, [initialEditedModelId]);
	const providerAuth = getProviderAuth(provider);
	const showApiKey = providerAuth.apiKey !== 'none';
	const extraFields = providerAuth.extraFields ?? [];
	const kind = providerKind(provider);
	const providerLabel = providerLabels[kind];
	const providerMeta = PROVIDER_META[kind];
	const defaultModelId = getDefaultModelId(provider);

	const defaultCredentials = Object.fromEntries(extraFields.map((f) => [f.name, '']));
	const inheritedKeyLabel = inheritedKeySource ? INHERITED_KEY_LABELS[inheritedKeySource] : null;

	const form = useForm({
		defaultValues: {
			apiKey: '',
			credentials: defaultCredentials,
			name: initialName ?? '',
			enabledModels: initialValues?.enabledModels ?? [],
			customModels: initialValues?.customModels ?? ([] as CustomModelMetadata[]),
			modelSettings: initialValues?.modelSettings ?? ({} as ModelSettingsMap),
			baseUrl: initialValues?.baseUrl ?? '',
		},
		onSubmit: async ({ value }) => {
			const filledCredentials = Object.fromEntries(Object.entries(value.credentials).filter(([, v]) => v));

			await onSubmit({
				apiKey: value.apiKey || undefined,
				credentials: Object.keys(filledCredentials).length > 0 ? filledCredentials : undefined,
				name: value.name,
				enabledModels: value.enabledModels,
				customModels: value.customModels,
				modelSettings: value.modelSettings,
				baseUrl: value.baseUrl || undefined,
			});
		},
	});

	const getApiKeyHint = () => {
		if (inheritedKeyLabel) {
			return `(optional - leave empty to use ${inheritedKeyLabel})`;
		}
		if (providerAuth.apiKey === 'optional') {
			return providerAuth.hint ? `(${providerAuth.hint})` : '(optional)';
		}
		if (isEditing) {
			return '(leave empty to keep current)';
		}
		return '';
	};

	const getApiKeyPlaceholder = () => {
		if (inheritedKeyLabel) {
			const credentialLabel = providerAuth.apiKey === 'optional' ? 'bearer token' : 'API key';
			return `Enter ${credentialLabel} to override ${inheritedKeyLabel}`;
		}
		if (providerAuth.apiKey === 'optional') {
			return 'Enter bearer token or leave empty for env credentials';
		}
		if (isEditing) {
			return 'Enter new API key to update';
		}
		return `Enter your ${providerLabel} API key`;
	};

	const saveProviderIfEditing = () => {
		if (isEditing) {
			void form.handleSubmit();
		}
	};

	const addCustomModel = () => {
		const trimmed = customModelInput.trim();
		if (!trimmed) {
			return;
		}
		const enabledModels = form.getFieldValue('enabledModels');
		if (!enabledModels.includes(trimmed)) {
			form.setFieldValue('enabledModels', [...enabledModels, trimmed]);
		}
		setCustomModelInput('');
	};

	const nameError = (value: string): string | undefined => {
		const trimmed = value.trim();
		if (!trimmed) {
			return 'Enter a credential name.';
		}
		if (trimmed.length > 80) {
			return 'Credential names can be at most 80 characters.';
		}
		return takenNames.includes(trimmed) ? `A credential named ${trimmed} already exists.` : undefined;
	};

	const nameField = (
		<form.Field name='name' validators={{ onChange: ({ value }: { value: string }) => nameError(value) }}>
			{(field) => {
				const invalid = nameError(field.state.value);
				return (
					<div className='grid gap-2'>
						<label htmlFor='provider-name' className='text-sm font-medium text-foreground'>
							Credential name <span className='text-muted-foreground font-normal'>(required)</span>
						</label>
						<Input
							id='provider-name'
							type='text'
							autoComplete='off'
							value={field.state.value}
							onChange={(e) => field.handleChange(e.target.value)}
							onBlur={field.handleBlur}
							required
							maxLength={80}
							placeholder={`e.g., ${providerLabel} production`}
						/>
						<p className={`text-xs ${invalid ? 'text-destructive' : 'text-muted-foreground'}`}>
							{invalid ?? 'Shown in model selectors and user-group access settings.'}
						</p>
					</div>
				);
			}}
		</form.Field>
	);

	const baseUrlField = (
		<form.Field name='baseUrl'>
			{(field) => (
				<div
					className={providerMeta.requiresBaseUrl ? 'grid gap-2' : 'grid gap-2 pl-4 border-l-2 border-border'}
				>
					<label htmlFor='base-url' className='text-sm font-medium text-foreground'>
						{providerMeta.baseUrlField?.label ?? 'Base URL'}{' '}
						<span className='text-muted-foreground font-normal'>
							{providerMeta.requiresBaseUrl ? '(required)' : '(optional)'}
						</span>
					</label>
					<Input
						id='base-url'
						type='url'
						autoComplete='off'
						value={field.state.value}
						onChange={(e) => field.handleChange(e.target.value)}
						onBlur={field.handleBlur}
						required={providerMeta.requiresBaseUrl}
						placeholder={`e.g., ${providerMeta.baseUrlField?.placeholder ?? providerMeta.defaultBaseUrl ?? 'http://localhost:8000/v1'}`}
					/>
					<p className='text-xs text-muted-foreground'>
						{providerMeta.baseUrlField?.description ??
							(providerMeta.requiresBaseUrl
								? 'The OpenAI-compatible endpoint to call, up to and including its version segment.'
								: 'Use a custom endpoint instead of the default provider URL.')}
					</p>
				</div>
			)}
		</form.Field>
	);

	const content = (
		<form
			onSubmit={(e) => {
				e.preventDefault();
				addCustomModel();
				form.handleSubmit();
			}}
			className='flex flex-col gap-3'
		>
			{/* Header */}
			<div className='flex items-center justify-between gap-4'>
				<div className='flex min-w-0 items-center gap-3'>
					<ProviderIconTile provider={provider} baseUrl={initialValues?.baseUrl} />
					<div className='grid min-w-0 gap-0.5'>
						<span className='text-sm font-medium text-foreground'>{title}</span>
						{inheritedKeyLabel && (
							<span className='text-xs text-muted-foreground'>Using {inheritedKeyLabel} API key</span>
						)}
					</div>
				</div>
				<Button variant='ghost-muted' size='icon-sm' onClick={onCancel} type='button' aria-label='Close'>
					<X className='size-4' />
				</Button>
			</div>

			{inheritedKeySource === 'config' && (
				<div className='flex items-start gap-3 p-3 rounded-lg bg-amber-500/10 border border-amber-500/20'>
					<TriangleAlert className='size-4 shrink-0 mt-0.5 text-amber-500' />
					<p className='text-xs text-amber-700 dark:text-amber-400'>
						This provider is defined in <span className='font-mono'>nao_config.yaml</span>. Settings saved
						here are stored in the project and take precedence over the file, so later edits to{' '}
						<span className='font-mono'>nao_config.yaml</span> are ignored until you delete this provider
						here.
					</p>
				</div>
			)}

			{nameField}

			{showApiKey && (
				<PasswordField
					form={form}
					name='apiKey'
					label='API Key'
					hint={getApiKeyHint()}
					placeholder={getApiKeyPlaceholder()}
					required={providerAuth.apiKey === 'required' && !isEditing && !inheritedKeySource}
				/>
			)}

			{providerMeta.requiresBaseUrl && baseUrlField}

			{extraFields.map((field) => {
				const FieldComponent = field.multiline ? TextareaField : field.secret ? PasswordField : TextField;
				const hint = isEditing ? '(leave empty to keep current)' : `(or set ${field.envVar} in env)`;
				return (
					<FieldComponent
						key={field.name}
						form={form}
						name={`credentials.${field.name}`}
						label={field.label}
						hint={hint}
						placeholder={field.placeholder ?? `Enter ${field.label}`}
					/>
				);
			})}

			{/* Model selection */}
			<form.Field name='enabledModels'>
				{(field) => {
					const enabledModels = field.state.value;

					const toggleModel = (modelId: string) => {
						if (enabledModels.includes(modelId)) {
							field.handleChange(enabledModels.filter((m) => m !== modelId));
							return;
						}

						// First selection while default is implicitly selected - keep the default too
						if (enabledModels.length === 0) {
							const defaultModel = currentModels.find((m) => m.default);
							if (defaultModel && defaultModel.id !== modelId) {
								field.handleChange([defaultModel.id, modelId]);
								return;
							}
						}

						field.handleChange([...enabledModels, modelId]);
					};

					return (
						<div className='grid gap-2'>
							<label className='text-sm font-medium text-foreground'>
								Enabled Models
								<span className='text-muted-foreground font-normal ml-1'>
									{defaultModelId
										? `(leave empty for default ${defaultModelId})`
										: '(add the model IDs your endpoint serves)'}
								</span>
							</label>
							<div className='flex flex-wrap gap-2'>
								{currentModels.map((model) => {
									const isExplicitlyEnabled = enabledModels.includes(model.id);
									const isDefaultSelected = enabledModels.length === 0 && model.default;
									const isEnabled = isExplicitlyEnabled || isDefaultSelected;

									if (isEnabled && supportsModelParameters(model.id)) {
										return (
											<div
												key={model.id}
												className={`flex items-center gap-1.5 pl-3 pr-1 py-1 ${MODEL_CHIP_CLASS} ${ENABLED_MODEL_CHIP_CLASS}`}
											>
												<button
													type='button'
													onClick={() => toggleModel(model.id)}
													className='flex items-center gap-1.5 cursor-pointer hover:opacity-80 transition-opacity'
												>
													<Check className='size-3' />
													{model.name}
												</button>
												<button
													type='button'
													onClick={() => setEditingModelParamsId(model.id)}
													className={MODEL_CHIP_ACTION_CLASS}
													aria-label={`Edit ${model.name} parameters`}
												>
													<MoreHorizontal className='size-3.5' />
												</button>
											</div>
										);
									}

									return (
										<button
											key={model.id}
											type='button'
											onClick={() => toggleModel(model.id)}
											className={`flex items-center gap-1.5 px-3 py-1 ${MODEL_CHIP_CLASS} ${isEnabled ? ENABLED_MODEL_CHIP_CLASS : DISABLED_MODEL_CHIP_CLASS}`}
										>
											{isEnabled && <Check className='size-3' />}
											{model.name}
										</button>
									);
								})}
								<form.Field name='customModels'>
									{(customModelsField) => {
										const customModels = customModelsField.state.value;
										return (
											<>
												{enabledModels.filter(isCustomModel).map((modelId) => {
													const metadata = customModels.find((m) => m.id === modelId);
													const label = metadata?.displayName?.trim() || modelId;
													return (
														<div
															key={modelId}
															className={`flex items-center gap-1.5 pl-2 pr-1 py-1 ${MODEL_CHIP_CLASS} ${ENABLED_MODEL_CHIP_CLASS}`}
														>
															<button
																type='button'
																onClick={() => toggleModel(modelId)}
																className='cursor-pointer hover:opacity-80 transition-opacity'
																aria-label={`Remove ${modelId}`}
															>
																<X className='size-2.5' />
															</button>
															<span title={modelId}>{label}</span>
															<button
																type='button'
																onClick={() => setEditingCustomModelId(modelId)}
																className={MODEL_CHIP_ACTION_CLASS}
																aria-label={`Edit ${modelId}`}
															>
																<MoreHorizontal className='size-3.5' />
															</button>
														</div>
													);
												})}
											</>
										);
									}}
								</form.Field>
							</div>
							<div className='flex gap-2 mt-1'>
								<Input
									type='text'
									value={customModelInput}
									onChange={(e) => setCustomModelInput(e.target.value)}
									onKeyDown={(e) => {
										if (e.key === 'Enter') {
											e.preventDefault();
											addCustomModel();
										}
									}}
									placeholder='Add custom model ID...'
									className='flex-1'
								/>
								<Button
									type='button'
									variant='outline'
									size='sm'
									onClick={addCustomModel}
									disabled={!customModelInput.trim()}
									className='h-9'
								>
									<Plus />
									Add
								</Button>
							</div>
							{kind === 'databricks' && (
								<DatabricksServingEndpoints
									configId={configId}
									getConnection={() => ({
										baseUrl: form.getFieldValue('baseUrl'),
										apiKey: form.getFieldValue('apiKey'),
										credentials: form.getFieldValue('credentials'),
									})}
									enabledModels={enabledModels}
									onAdd={(endpoint) => field.handleChange([...enabledModels, endpoint])}
								/>
							)}
						</div>
					);
				}}
			</form.Field>

			{/* Advanced settings toggle */}
			{!providerMeta.requiresBaseUrl && (
				<>
					<button
						type='button'
						onClick={() => setShowAdvanced(!showAdvanced)}
						className='flex items-center gap-1 text-xs text-muted-foreground hover:text-foreground transition-colors'
					>
						<ChevronDown className={`size-3 transition-transform ${showAdvanced ? 'rotate-180' : ''}`} />
						Advanced settings
					</button>
					{showAdvanced && baseUrlField}
				</>
			)}

			{/* Error display */}
			{error && <FormError error={error.message} />}

			{/* Action buttons */}
			<div className='flex justify-end gap-2 pt-2'>
				<Button variant='ghost' size='sm' onClick={onCancel} type='button'>
					Cancel
				</Button>
				<form.Subscribe selector={(state: { canSubmit: boolean }) => state.canSubmit}>
					{(canSubmit: boolean) => (
						<Button size='sm' type='submit' disabled={!canSubmit || isPending}>
							{showPlusIcon && <Plus className='size-4 mr-1' />}
							{isEditing ? 'Save Changes' : 'Save'}
						</Button>
					)}
				</form.Subscribe>
			</div>
		</form>
	);

	const customModelDialog = (
		<form.Field name='customModels'>
			{(field) => (
				<CustomModelDialog
					open={editingCustomModelId !== null}
					onOpenChange={(open) => {
						if (!open) {
							setEditingCustomModelId(null);
						}
					}}
					provider={provider}
					modelId={editingCustomModelId ?? ''}
					value={field.state.value.find((m) => m.id === editingCustomModelId)}
					onSave={(metadata) => {
						const next = field.state.value.filter((m) => m.id !== metadata.id);
						field.handleChange([...next, metadata]);
					}}
					parametersValue={
						editingCustomModelId ? form.getFieldValue('modelSettings')[editingCustomModelId] : undefined
					}
					onSaveParameters={(settings) => {
						if (!editingCustomModelId) {
							return;
						}
						const next = applySavedModelSettings({
							provider,
							enabledModels: form.getFieldValue('enabledModels'),
							modelSettings: form.getFieldValue('modelSettings'),
							modelId: editingCustomModelId,
							settings,
						});
						form.setFieldValue('modelSettings', next.modelSettings);
						saveProviderIfEditing();
					}}
				/>
			)}
		</form.Field>
	);

	const modelParametersDialog = (
		<form.Field name='modelSettings'>
			{(field) => {
				const model = currentModels.find((m) => m.id === editingModelParamsId);
				return (
					<ModelParametersDialog
						open={editingModelParamsId !== null}
						onOpenChange={(open) => {
							if (!open) {
								setEditingModelParamsId(null);
							}
						}}
						provider={provider}
						model={{
							id: editingModelParamsId ?? '',
							name: model?.name ?? editingModelParamsId ?? '',
						}}
						value={editingModelParamsId ? field.state.value[editingModelParamsId] : undefined}
						onSave={(settings) => {
							if (!editingModelParamsId) {
								return;
							}
							const enabledModels = form.getFieldValue('enabledModels');
							const next = applySavedModelSettings({
								provider,
								enabledModels,
								modelSettings: field.state.value,
								modelId: editingModelParamsId,
								settings,
							});
							if (next.enabledModels !== enabledModels) {
								form.setFieldValue('enabledModels', next.enabledModels);
							}
							field.handleChange(next.modelSettings);
							saveProviderIfEditing();
						}}
					/>
				);
			}}
		</form.Field>
	);

	return (
		<>
			<div
				ref={containerRef}
				className='flex flex-col gap-3 p-4 bg-muted/30 shadow-[inset_2px_0_0_0_var(--color-primary)]'
			>
				{content}
			</div>
			{customModelDialog}
			{modelParametersDialog}
		</>
	);
}
