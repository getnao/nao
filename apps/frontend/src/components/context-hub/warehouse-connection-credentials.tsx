import { requestWarehouseCredentials } from '@nao/shared/tools';
import {
	getWarehouseCredentialField,
	isWarehouseDataScopeField,
	isWarehouseProvider,
	SNOWFLAKE_AUTH_MODES,
	WAREHOUSE_SSH_TUNNEL_FIELDS,
	WAREHOUSE_SSH_TUNNEL_PROVIDERS,
} from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TrpcRouter } from '@nao/backend/trpc';
import type {
	SnowflakeAuthMode,
	WarehouseSshTunnelFieldDefinition,
	WarehouseSshTunnelFormKey,
} from '@nao/shared/warehouse-credentials';
import type { inferRouterInputs, inferRouterOutputs } from '@trpc/server';
import type { ChangeEvent, ClipboardEvent, DragEvent, FocusEvent, FormEvent, KeyboardEvent } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';
import { Textarea } from '@/components/ui/textarea';
import { useActiveProjectId } from '@/lib/active-project';
import { invalidateExplorerQueries } from '@/lib/context-explorer-queries';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

const STORED_VALUE_MASK = '••••••••';
const DATA_SCOPE_DESCRIPTION = 'This setting affects synced tables and isn’t editable here.';

export type WarehouseConfigSummary = inferRouterOutputs<TrpcRouter>['project']['getWarehouseConfigSummaries'][number];
type WarehouseConfigField = WarehouseConfigSummary['fields'][number];
type WarehouseCredentialsUpdate = inferRouterInputs<TrpcRouter>['project']['updateWarehouseConnectionCredentials'];
type WarehouseSshTunnelOperation = NonNullable<WarehouseCredentialsUpdate['sshTunnel']>;
type WarehouseSshTunnelUpdateValues = Extract<WarehouseSshTunnelOperation, { action: 'update' }>['values'];

export function WarehouseConnectionCredentials({
	summary,
	onDirtyChange,
}: {
	summary: WarehouseConfigSummary;
	onDirtyChange: (isDirty: boolean) => void;
}) {
	const projectId = useActiveProjectId();

	return (
		<WarehouseConnectionCredentialsForm
			key={`${projectId}:${summary.name}`}
			summary={summary}
			onDirtyChange={onDirtyChange}
		/>
	);
}

function WarehouseConnectionCredentialsForm({
	summary,
	onDirtyChange,
}: {
	summary: WarehouseConfigSummary;
	onDirtyChange: (isDirty: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const [replacements, setReplacements] = useState<Record<string, string>>({});
	const [authenticationMethodReplacement, setAuthenticationMethodReplacement] = useState<SnowflakeAuthMode | null>(
		null,
	);
	const [showAuthenticationErrors, setShowAuthenticationErrors] = useState(false);
	const [sshTunnelEnabledReplacement, setSshTunnelEnabledReplacement] = useState<boolean | null>(null);
	const [sshTunnelReplacements, setSshTunnelReplacements] = useState<
		Partial<Record<WarehouseSshTunnelFormKey, string>>
	>({});
	const [showSshTunnelErrors, setShowSshTunnelErrors] = useState(false);
	const [savedFields, setSavedFields] = useState<Set<string>>(new Set());
	const [saved, setSaved] = useState(false);
	const [draftConfigHash, setDraftConfigHash] = useState<string | null>(null);
	useEffect(() => {
		if (
			Object.keys(replacements).length === 0 &&
			authenticationMethodReplacement === null &&
			sshTunnelEnabledReplacement === null &&
			Object.keys(sshTunnelReplacements).length === 0
		) {
			setDraftConfigHash(null);
		}
	}, [authenticationMethodReplacement, replacements, sshTunnelEnabledReplacement, sshTunnelReplacements]);
	const updateMutation = useMutation({
		...trpc.project.updateWarehouseConnectionCredentials.mutationOptions(),
		onSuccess: async (_data, variables) => {
			setReplacements({});
			setAuthenticationMethodReplacement(null);
			setShowAuthenticationErrors(false);
			setSshTunnelEnabledReplacement(null);
			setSshTunnelReplacements({});
			setShowSshTunnelErrors(false);
			setDraftConfigHash(null);
			setSavedFields((current) => {
				const next = new Set([...current, ...Object.keys(variables.values)]);

				for (const fieldName of variables.removeFields ?? []) {
					next.delete(fieldName);
				}

				return next;
			});
			setSaved(true);
			await Promise.all([
				queryClient.invalidateQueries({
					queryKey: trpc.project.getWarehouseConfigSummaries.queryKey(),
				}),
				invalidateExplorerQueries(queryClient),
			]);
		},
	});
	const discardDraft = () => {
		setReplacements({});
		setAuthenticationMethodReplacement(null);
		setShowAuthenticationErrors(false);
		setSshTunnelEnabledReplacement(null);
		setSshTunnelReplacements({});
		setShowSshTunnelErrors(false);
		setDraftConfigHash(null);
		setSavedFields(new Set());
		setSaved(false);
		updateMutation.reset();
	};
	const beginDraft = () => {
		setDraftConfigHash((current) => current ?? summary.configHash);
		setSaved(false);
	};
	const changedValues = Object.fromEntries(Object.entries(replacements).filter(([, value]) => value.length > 0));
	const authenticationMethod =
		summary.provider === 'snowflake'
			? (authenticationMethodReplacement ?? summary.authenticationMethod ?? 'password')
			: null;
	const authenticationMethodChanged =
		authenticationMethodReplacement !== null && authenticationMethodReplacement !== summary.authenticationMethod;
	const missingAuthenticationFields = new Set<string>(
		authenticationMethodChanged
			? (
					SNOWFLAKE_AUTH_MODES.find((method) => method.value === authenticationMethod)?.requiredFields ?? []
				).filter(
					(fieldName) =>
						!summary.fields.some((field) => field.name === fieldName && field.configured) &&
						!Object.hasOwn(changedValues, fieldName),
				)
			: [],
	);
	const supportsSshTunnel =
		summary.provider !== null &&
		isWarehouseProvider(summary.provider) &&
		WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(summary.provider);
	const sshTunnelConfigured = summary.sshTunnel?.configured ?? false;
	const sshTunnelEnabled = sshTunnelEnabledReplacement ?? sshTunnelConfigured;
	const sshTunnelValues = buildSshTunnelValues(sshTunnelReplacements);
	const sshTunnelRemoveFields: Array<'sshPrivateKeyPassphrase'> =
		summary.sshTunnel?.passphraseConfigured &&
		Object.hasOwn(sshTunnelReplacements, 'sshPrivateKeyPassphrase') &&
		sshTunnelReplacements.sshPrivateKeyPassphrase?.length === 0
			? ['sshPrivateKeyPassphrase']
			: [];
	const sshTunnelOperation: WarehouseSshTunnelOperation | undefined = !supportsSshTunnel
		? undefined
		: !sshTunnelEnabled && sshTunnelConfigured
			? { action: 'remove' }
			: sshTunnelEnabled && (!sshTunnelConfigured || Object.keys(sshTunnelReplacements).length > 0)
				? {
						action: 'update',
						values: sshTunnelValues,
						...(sshTunnelRemoveFields.length > 0 ? { removeFields: sshTunnelRemoveFields } : {}),
					}
				: undefined;
	const missingSshTunnelFields = new Set<WarehouseSshTunnelFormKey>(
		sshTunnelOperation?.action === 'update'
			? WAREHOUSE_SSH_TUNNEL_FIELDS.filter(
					(field) =>
						field.required &&
						(!sshTunnelConfigured || Object.hasOwn(sshTunnelReplacements, field.formKey)) &&
						!sshTunnelReplacements[field.formKey]?.trim(),
				).map((field) => field.formKey)
			: [],
	);

	const removedFieldNames = new Set(
		summary.fields
			.filter(
				(field) =>
					(field.configured || savedFields.has(field.name)) &&
					isRemovableCredentialField(summary.provider, field.name) &&
					Object.hasOwn(replacements, field.name) &&
					replacements[field.name].length === 0,
			)
			.map((field) => field.name),
	);
	const invalidClearedFieldNames = new Set(
		summary.fields
			.filter(
				(field) =>
					(field.configured || savedFields.has(field.name)) &&
					!isSecretCredentialField(summary.provider, field.name) &&
					!isRemovableCredentialField(summary.provider, field.name) &&
					Object.hasOwn(replacements, field.name) &&
					replacements[field.name].length === 0,
			)
			.map((field) => field.name),
	);
	const shouldSubmitAuthenticationMethod =
		authenticationMethod !== null &&
		(authenticationMethodChanged ||
			Object.keys(changedValues).some(isSnowflakeAuthenticationField) ||
			[...removedFieldNames].some(isSnowflakeAuthenticationField));

	const hasInvalidFields =
		invalidClearedFieldNames.size > 0 ||
		(showAuthenticationErrors && missingAuthenticationFields.size > 0) ||
		(showSshTunnelErrors && missingSshTunnelFields.size > 0);
	const hasChanges =
		Object.keys(changedValues).length > 0 ||
		removedFieldNames.size > 0 ||
		invalidClearedFieldNames.size > 0 ||
		missingAuthenticationFields.size > 0 ||
		authenticationMethodChanged ||
		sshTunnelOperation !== undefined;
	const isDraftStale = draftConfigHash !== null && draftConfigHash !== summary.configHash;
	const canSave =
		(Object.keys(changedValues).length > 0 ||
			removedFieldNames.size > 0 ||
			authenticationMethodChanged ||
			sshTunnelOperation !== undefined) &&
		!hasInvalidFields &&
		!isDraftStale;
	useEffect(() => {
		onDirtyChange(hasChanges);
	}, [hasChanges, onDirtyChange]);
	const providerLabel =
		summary.provider && summary.provider in requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS
			? requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS[
					summary.provider as keyof typeof requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS
				]
			: (summary.provider ?? 'warehouse');

	return (
		<section aria-label={`${providerLabel} credentials`} className='flex flex-col gap-5'>
			<div className='flex min-w-0 items-center gap-3'>
				<div className='flex size-10 shrink-0 items-center justify-center rounded-lg border border-violet/20 bg-violet/10 text-primary'>
					<DatabaseIcon dialect={summary.provider ?? undefined} className='size-5' />
				</div>
				<div className='min-w-0'>
					<h2 className='font-borna text-lg font-medium tracking-tight text-foreground'>
						Edit {providerLabel} credentials
					</h2>
					<p className='text-xs text-muted-foreground'>
						Credentials are sent securely to nao and are never shared with the agent.
					</p>
				</div>
			</div>
			<div className='grid gap-4 sm:grid-cols-2 [&>*]:min-w-0'>
				{authenticationMethod && (
					<div className='grid gap-2'>
						<label
							htmlFor='warehouse-authentication-method'
							className='text-sm font-medium text-foreground'
						>
							Authentication
						</label>
						<Select
							value={authenticationMethod}
							onValueChange={(value) => {
								const nextMethod = value as SnowflakeAuthMode;
								beginDraft();
								setShowAuthenticationErrors(false);
								setAuthenticationMethodReplacement(
									nextMethod === summary.authenticationMethod ? null : nextMethod,
								);
								const retainedFields = new Set<string>(
									SNOWFLAKE_AUTH_MODES.find((method) => method.value === nextMethod)
										?.credentialFields ?? [],
								);
								setReplacements((current) =>
									Object.fromEntries(
										Object.entries(current).filter(
											([fieldName]) =>
												!isSnowflakeAuthenticationField(fieldName) ||
												retainedFields.has(fieldName),
										),
									),
								);
							}}
							disabled={updateMutation.isPending}
						>
							<SelectTrigger id='warehouse-authentication-method' className='w-full'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent>
								{SNOWFLAKE_AUTH_MODES.map((method) => (
									<SelectItem key={method.value} value={method.value}>
										{method.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					</div>
				)}
				{summary.fields
					.filter((field) => isVisibleCredentialField(summary.provider, field, authenticationMethod))
					.map((field) => {
						const isConfigured = field.configured || savedFields.has(field.name);
						const isReplacing = Object.hasOwn(replacements, field.name);
						const isSecret = isSecretCredentialField(summary.provider, field.name);
						const isRemovable = isRemovableCredentialField(summary.provider, field.name);
						return (
							<CredentialField
								key={field.name}
								field={field}
								provider={summary.provider}
								isConfigured={isConfigured}
								isReplacing={isReplacing}
								isRemovable={isRemovable}
								value={isReplacing ? replacements[field.name] : (field.value ?? '')}
								disabled={updateMutation.isPending}
								onCancelReplacing={() => {
									setReplacements((current) => {
										const next = { ...current };
										delete next[field.name];
										return next;
									});
								}}
								onChange={(value) => {
									beginDraft();
									setReplacements((current) => {
										const next = { ...current };
										if (
											(!isConfigured && value.length === 0) ||
											(!isSecret && value === (field.value ?? ''))
										) {
											delete next[field.name];
										} else {
											next[field.name] = value;
										}
										return next;
									});
								}}
								error={
									invalidClearedFieldNames.has(field.name)
										? 'Cannot be empty'
										: showAuthenticationErrors && missingAuthenticationFields.has(field.name)
											? 'Required'
											: null
								}
							/>
						);
					})}
			</div>
			{supportsSshTunnel && (
				<div className='grid gap-4 border-t pt-5'>
					<div className='flex items-center justify-between gap-4'>
						<div>
							<label htmlFor='warehouse-ssh-tunnel' className='text-sm font-medium text-foreground'>
								Use SSH tunnel
							</label>
							<p className='text-xs text-muted-foreground'>
								Connect through a public SSH bastion before reaching the warehouse.
							</p>
						</div>
						<Switch
							id='warehouse-ssh-tunnel'
							checked={sshTunnelEnabled}
							onCheckedChange={(enabled) => {
								beginDraft();
								setShowSshTunnelErrors(false);
								setSshTunnelEnabledReplacement(enabled === sshTunnelConfigured ? null : enabled);
								if (!enabled && !sshTunnelConfigured) {
									setSshTunnelReplacements({});
								}
							}}
							disabled={updateMutation.isPending}
						/>
					</div>
					{sshTunnelEnabled && (
						<div className='grid gap-4 sm:grid-cols-2 [&>*]:min-w-0'>
							{WAREHOUSE_SSH_TUNNEL_FIELDS.map((field) => {
								const isReplacing = Object.hasOwn(sshTunnelReplacements, field.formKey);
								const configuredValue = getSshTunnelSummaryValue(summary, field.formKey);
								const isConfigured = field.secret
									? isSshTunnelSecretConfigured(summary, field.formKey)
									: configuredValue.length > 0;
								return (
									<SshTunnelField
										key={field.formKey}
										definition={field}
										isConfigured={isConfigured}
										isReplacing={isReplacing}
										isRemovable={!field.required}
										value={
											isReplacing ? (sshTunnelReplacements[field.formKey] ?? '') : configuredValue
										}
										disabled={updateMutation.isPending}
										error={
											showSshTunnelErrors && missingSshTunnelFields.has(field.formKey)
												? 'Required'
												: null
										}
										onCancelReplacing={() => {
											setSshTunnelReplacements((current) => {
												const next = { ...current };
												delete next[field.formKey];
												return next;
											});
										}}
										onChange={(value) => {
											beginDraft();
											setSshTunnelReplacements((current) => {
												const next = { ...current };
												if (
													(!isConfigured && value.length === 0) ||
													(!field.secret && value === configuredValue)
												) {
													delete next[field.formKey];
												} else {
													next[field.formKey] = value;
												}
												return next;
											});
										}}
									/>
								);
							})}
						</div>
					)}
				</div>
			)}
			{isDraftStale && (
				<Callout variant='warning' role='alert' className='items-center text-xs [&>svg]:mt-0'>
					<div className='flex flex-wrap items-center justify-between gap-2'>
						<span>
							Warehouse configuration changed while you were editing. Your draft is preserved but cannot
							be saved against the newer configuration.
						</span>
						<Button type='button' variant='outline' size='sm' onClick={discardDraft}>
							Discard draft and use latest configuration
						</Button>
					</div>
				</Callout>
			)}
			<div className='flex items-center justify-end gap-3'>
				{updateMutation.error && (
					<span role='alert' className='text-right text-xs text-destructive'>
						{updateMutation.error.message}
					</span>
				)}
				<span role='status' className='sr-only'>
					{saved ? 'Warehouse credentials saved.' : ''}
				</span>
				<Button
					size='sm'
					className='rounded-full'
					onClick={() => {
						if (missingAuthenticationFields.size > 0 || missingSshTunnelFields.size > 0) {
							setShowAuthenticationErrors(missingAuthenticationFields.size > 0);
							setShowSshTunnelErrors(missingSshTunnelFields.size > 0);
							return;
						}
						updateMutation.mutate({
							connectionName: summary.name,
							configHash: draftConfigHash ?? summary.configHash,
							values: changedValues,
							...(shouldSubmitAuthenticationMethod ? { authenticationMethod } : {}),
							...(removedFieldNames.size > 0 ? { removeFields: [...removedFieldNames] } : {}),
							...(sshTunnelOperation ? { sshTunnel: sshTunnelOperation } : {}),
						});
					}}
					disabled={!canSave || updateMutation.isPending}
					isLoading={updateMutation.isPending}
				>
					{!updateMutation.isPending && <Check className='size-3.5' />}
					{saved ? 'Saved!' : 'Save'}
				</Button>
			</div>
		</section>
	);
}

function CredentialField({
	field,
	provider,
	isConfigured,
	isReplacing,
	isRemovable,
	value,
	disabled,
	onCancelReplacing,
	onChange,
	error,
}: {
	field: WarehouseConfigField;
	provider: string | null;
	isConfigured: boolean;
	isReplacing: boolean;
	isRemovable: boolean;
	value: string;
	disabled: boolean;
	onCancelReplacing: () => void;
	onChange: (value: string) => void;
	error: string | null;
}) {
	const inputId = `warehouse-config-${field.name}`;
	const errorId = `${inputId}-error`;
	const definition =
		provider && isWarehouseProvider(provider) ? getWarehouseCredentialField(provider, field.name) : undefined;
	const isDataScope =
		provider !== null && isWarehouseProvider(provider) && isWarehouseDataScopeField(provider, field.name);
	const isSecret = isSecretCredentialField(provider, field.name);
	const showsStoredSecret = isSecret && isConfigured && !isReplacing;
	const willRemove = isRemovable && isConfigured && isReplacing && value.length === 0;
	const displayedValue = showsStoredSecret ? STORED_VALUE_MASK : value;
	const placeholder = showsStoredSecret
		? undefined
		: isSecret && isReplacing
			? 'Enter a new value'
			: isDataScope
				? getDataScopePlaceholder(provider, field.name, definition?.required)
				: 'Not configured';
	const configuredDescriptionId = `${inputId}-configured`;
	const dataScopeDescriptionId = `${inputId}-data-scope`;
	const removalId = `${inputId}-removal`;
	const describedBy = [
		error ? errorId : null,
		showsStoredSecret ? configuredDescriptionId : null,
		isDataScope ? dataScopeDescriptionId : null,
		willRemove ? removalId : null,
	]
		.filter(Boolean)
		.join(' ');
	return (
		<div className={definition?.input === 'textarea' ? 'grid gap-2 sm:col-span-2' : 'grid gap-2'}>
			<FieldLabel
				inputId={inputId}
				label={field.label}
				error={error}
				errorId={errorId}
				willRemove={willRemove}
				removalId={removalId}
				disabled={disabled}
				onUndo={onCancelReplacing}
			/>
			{definition?.input === 'textarea' ? (
				<div className='relative'>
					<Textarea
						id={inputId}
						aria-invalid={error ? true : undefined}
						aria-describedby={describedBy || undefined}
						autoComplete='new-password'
						autoFocus={isSecret && isConfigured && isReplacing}
						value={displayedValue}
						onChange={(event) => {
							if (!showsStoredSecret) {
								onChange(event.target.value);
							}
						}}
						onBeforeInput={(event) => {
							handleStoredSecretBeforeInput(event, showsStoredSecret, onChange);
						}}
						onKeyDown={(event) => {
							handleStoredSecretKeyDown(event, showsStoredSecret, onChange);
						}}
						onPaste={(event) => {
							handleStoredSecretPaste(event, showsStoredSecret, onChange);
						}}
						onCut={(event) => {
							handleStoredSecretClear(event, showsStoredSecret, onChange);
						}}
						onDrop={(event) => {
							handleStoredSecretDrop(event, showsStoredSecret, onChange);
						}}
						onFocus={(event) => {
							if (showsStoredSecret) {
								event.currentTarget.select();
							}
						}}
						onBlur={() => {
							if (isSecret && isConfigured && isReplacing && value.length === 0 && !isRemovable) {
								onCancelReplacing();
							}
						}}
						placeholder={placeholder}
						className={cn(
							'max-h-40 min-h-32 field-sizing-fixed overflow-y-auto',
							isDataScope && 'cursor-not-allowed bg-muted/50 text-muted-foreground shadow-none',
						)}
						spellCheck={false}
						disabled={disabled}
						readOnly={isDataScope}
						title={isDataScope ? DATA_SCOPE_DESCRIPTION : undefined}
					/>
					{showsStoredSecret && <StoredSecretDescription descriptionId={configuredDescriptionId} />}
				</div>
			) : (
				<div className='relative'>
					<Input
						key={isSecret ? (showsStoredSecret ? 'stored-secret' : 'secret-replacement') : 'value'}
						id={inputId}
						aria-invalid={error ? true : undefined}
						aria-describedby={describedBy || undefined}
						type={isSecret ? 'password' : definition?.input === 'number' ? 'number' : 'text'}
						autoComplete={isSecret ? 'new-password' : 'off'}
						autoFocus={isSecret && isConfigured && isReplacing}
						showPasswordToggle={isSecret && !showsStoredSecret && value.length > 0}
						value={displayedValue}
						onChange={(event) => {
							if (!showsStoredSecret) {
								onChange(event.target.value);
							}
						}}
						onBeforeInput={(event) => {
							handleStoredSecretBeforeInput(event, showsStoredSecret, onChange);
						}}
						onKeyDown={(event) => {
							handleStoredSecretKeyDown(event, showsStoredSecret, onChange);
						}}
						onPaste={(event) => {
							handleStoredSecretPaste(event, showsStoredSecret, onChange);
						}}
						onCut={(event) => {
							handleStoredSecretClear(event, showsStoredSecret, onChange);
						}}
						onDrop={(event) => {
							handleStoredSecretDrop(event, showsStoredSecret, onChange);
						}}
						onFocus={(event) => {
							if (showsStoredSecret) {
								event.currentTarget.select();
							}
						}}
						onBlur={() => {
							if (isSecret && isConfigured && isReplacing && value.length === 0 && !isRemovable) {
								onCancelReplacing();
							}
						}}
						placeholder={placeholder}
						disabled={disabled}
						readOnly={isDataScope}
						className={
							isDataScope ? 'cursor-not-allowed bg-muted/50 text-muted-foreground shadow-none' : undefined
						}
						title={isDataScope ? DATA_SCOPE_DESCRIPTION : undefined}
					/>
					{showsStoredSecret && <StoredSecretDescription descriptionId={configuredDescriptionId} />}
				</div>
			)}
			{isDataScope && (
				<p id={dataScopeDescriptionId} className='sr-only'>
					{DATA_SCOPE_DESCRIPTION}
				</p>
			)}
		</div>
	);
}

function SshTunnelField({
	definition,
	isConfigured,
	isReplacing,
	isRemovable,
	value,
	disabled,
	error,
	onCancelReplacing,
	onChange,
}: {
	definition: WarehouseSshTunnelFieldDefinition;
	isConfigured: boolean;
	isReplacing: boolean;
	isRemovable: boolean;
	value: string;
	disabled: boolean;
	error: string | null;
	onCancelReplacing: () => void;
	onChange: (value: string) => void;
}) {
	const inputId = `warehouse-ssh-${definition.formKey}`;
	const errorId = `${inputId}-error`;
	const showsStoredSecret = definition.secret && isConfigured && !isReplacing;
	const willRemove = isRemovable && isConfigured && isReplacing && value.length === 0;
	const displayedValue = showsStoredSecret ? STORED_VALUE_MASK : value;
	const configuredDescriptionId = `${inputId}-configured`;
	const removalId = `${inputId}-removal`;
	const describedBy = [
		error ? errorId : null,
		showsStoredSecret ? configuredDescriptionId : null,
		willRemove ? removalId : null,
	]
		.filter(Boolean)
		.join(' ');
	const sharedProps = {
		id: inputId,
		'aria-invalid': error ? true : undefined,
		'aria-describedby': describedBy || undefined,
		autoComplete: definition.secret ? 'new-password' : 'off',
		autoFocus: definition.secret && isConfigured && isReplacing,
		value: displayedValue,
		placeholder: showsStoredSecret ? undefined : definition.placeholder,
		disabled,
		onChange: (event: ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			if (!showsStoredSecret) {
				onChange(event.target.value);
			}
		},
		onBeforeInput: (event: FormEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			handleStoredSecretBeforeInput(event, showsStoredSecret, onChange);
		},
		onKeyDown: (event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			handleStoredSecretKeyDown(event, showsStoredSecret, onChange);
		},
		onPaste: (event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			handleStoredSecretPaste(event, showsStoredSecret, onChange);
		},
		onCut: (event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			handleStoredSecretClear(event, showsStoredSecret, onChange);
		},
		onDrop: (event: DragEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			handleStoredSecretDrop(event, showsStoredSecret, onChange);
		},
		onFocus: (event: FocusEvent<HTMLInputElement | HTMLTextAreaElement>) => {
			if (showsStoredSecret) {
				event.currentTarget.select();
			}
		},
		onBlur: () => {
			if (definition.secret && isConfigured && isReplacing && value.length === 0 && !isRemovable) {
				onCancelReplacing();
			}
		},
	};

	return (
		<div className={definition.fullWidth ? 'grid gap-2 sm:col-span-2' : 'grid gap-2'}>
			<FieldLabel
				inputId={inputId}
				label={definition.label}
				error={error}
				errorId={errorId}
				willRemove={willRemove}
				removalId={removalId}
				disabled={disabled}
				onUndo={onCancelReplacing}
			/>
			{definition.input === 'textarea' ? (
				<div className='relative'>
					<Textarea {...sharedProps} className='max-h-40 min-h-32 field-sizing-fixed overflow-y-auto' />
					{showsStoredSecret && <StoredSecretDescription descriptionId={configuredDescriptionId} />}
				</div>
			) : (
				<div className='relative'>
					<Input
						key={definition.secret ? (showsStoredSecret ? 'stored-secret' : 'secret-replacement') : 'value'}
						{...sharedProps}
						type={definition.secret ? 'password' : definition.input}
						showPasswordToggle={definition.secret && !showsStoredSecret && value.length > 0}
					/>
					{showsStoredSecret && <StoredSecretDescription descriptionId={configuredDescriptionId} />}
				</div>
			)}
			{definition.hint && !willRemove && <p className='text-xs text-muted-foreground'>{definition.hint}</p>}
		</div>
	);
}

function FieldLabel({
	inputId,
	label,
	error,
	errorId,
	willRemove,
	removalId,
	disabled,
	onUndo,
}: {
	inputId: string;
	label: string;
	error: string | null;
	errorId: string;
	willRemove: boolean;
	removalId: string;
	disabled: boolean;
	onUndo: () => void;
}) {
	return (
		<div className='flex min-w-0 items-center justify-between gap-2'>
			<label htmlFor={inputId} className='min-w-0 truncate text-sm font-medium text-foreground'>
				{label}
			</label>
			<div className='flex h-5 shrink-0 items-center gap-1.5 whitespace-nowrap text-[11px] leading-3'>
				{error && (
					<span id={errorId} role='alert' className='text-destructive'>
						{error}
					</span>
				)}
				{willRemove && <FieldRemovalNotice id={removalId} disabled={disabled} onUndo={onUndo} />}
			</div>
		</div>
	);
}

function FieldRemovalNotice({ id, disabled, onUndo }: { id: string; disabled: boolean; onUndo: () => void }) {
	return (
		<div className='flex items-center gap-1.5 text-muted-foreground'>
			<span id={id} role='status'>
				Removed on save
			</span>
			<Button
				type='button'
				variant='ghost'
				size='sm'
				className='h-5 shrink-0 rounded-full px-1 py-0 text-[11px] leading-3'
				onClick={onUndo}
				disabled={disabled}
			>
				Undo
			</Button>
		</div>
	);
}

function StoredSecretDescription({ descriptionId }: { descriptionId: string }) {
	return (
		<span id={descriptionId} className='sr-only'>
			A secret is configured. Enter a new value to replace it.
		</span>
	);
}

function handleStoredSecretBeforeInput(
	event: FormEvent<HTMLInputElement | HTMLTextAreaElement>,
	showsStoredSecret: boolean,
	onChange: (value: string) => void,
): void {
	if (!showsStoredSecret) {
		return;
	}
	const inputEvent = event.nativeEvent as InputEvent;
	event.preventDefault();
	if (inputEvent.inputType?.startsWith('delete')) {
		onChange('');
	} else if (typeof inputEvent.data === 'string') {
		onChange(inputEvent.data);
	}
}

function handleStoredSecretKeyDown(
	event: KeyboardEvent<HTMLInputElement | HTMLTextAreaElement>,
	showsStoredSecret: boolean,
	onChange: (value: string) => void,
): void {
	if (!showsStoredSecret) {
		return;
	}
	if (event.key === 'Backspace' || event.key === 'Delete') {
		handleStoredSecretClear(event, showsStoredSecret, onChange);
	} else if (event.key.length === 1 && !event.ctrlKey && !event.metaKey && !event.altKey) {
		event.preventDefault();
		onChange(event.key);
	}
}

function handleStoredSecretPaste(
	event: ClipboardEvent<HTMLInputElement | HTMLTextAreaElement>,
	showsStoredSecret: boolean,
	onChange: (value: string) => void,
): void {
	if (showsStoredSecret) {
		event.preventDefault();
		onChange(event.clipboardData.getData('text'));
	}
}

function handleStoredSecretDrop(
	event: DragEvent<HTMLInputElement | HTMLTextAreaElement>,
	showsStoredSecret: boolean,
	onChange: (value: string) => void,
): void {
	if (showsStoredSecret) {
		event.preventDefault();
		onChange(event.dataTransfer.getData('text'));
	}
}

function handleStoredSecretClear(
	event: { preventDefault: () => void },
	showsStoredSecret: boolean,
	onChange: (value: string) => void,
): void {
	if (showsStoredSecret) {
		event.preventDefault();
		onChange('');
	}
}

function buildSshTunnelValues(
	replacements: Partial<Record<WarehouseSshTunnelFormKey, string>>,
): WarehouseSshTunnelUpdateValues {
	return {
		...(replacements.sshHost && { sshHost: replacements.sshHost }),
		...(replacements.sshPort && { sshPort: Number(replacements.sshPort) }),
		...(replacements.sshUsername && { sshUsername: replacements.sshUsername }),
		...(replacements.sshPrivateKey && { sshPrivateKey: replacements.sshPrivateKey }),
		...(replacements.sshPrivateKeyPassphrase && {
			sshPrivateKeyPassphrase: replacements.sshPrivateKeyPassphrase,
		}),
		...(replacements.sshHostKey && { sshHostKey: replacements.sshHostKey }),
	};
}

function getSshTunnelSummaryValue(summary: WarehouseConfigSummary, field: WarehouseSshTunnelFormKey): string {
	const tunnel = summary.sshTunnel;
	if (!tunnel) {
		return '';
	}
	switch (field) {
		case 'sshHost':
			return tunnel.sshHost ?? '';
		case 'sshPort':
			return tunnel.sshPort === null ? '' : String(tunnel.sshPort);
		case 'sshUsername':
			return tunnel.sshUsername ?? '';
		case 'sshHostKey':
			return tunnel.sshHostKey ?? '';
		default:
			return '';
	}
}

function isSshTunnelSecretConfigured(summary: WarehouseConfigSummary, field: WarehouseSshTunnelFormKey): boolean {
	if (field === 'sshPrivateKey') {
		return summary.sshTunnel?.privateKeyConfigured ?? false;
	}
	if (field === 'sshPrivateKeyPassphrase') {
		return summary.sshTunnel?.passphraseConfigured ?? false;
	}
	return false;
}

function isVisibleCredentialField(
	provider: string | null,
	field: WarehouseConfigField,
	authenticationMethod: SnowflakeAuthMode | null,
): boolean {
	if (!provider || !isWarehouseProvider(provider)) {
		return false;
	}
	const definition = getWarehouseCredentialField(provider, field.name);
	if (definition?.authenticationMethod) {
		return toSnowflakeAuthenticationMethod(definition.authenticationMethod) === authenticationMethod;
	}
	return (
		definition !== undefined &&
		definition.onboarding !== 'hidden' &&
		(field.configured || !definition.authenticationMethod)
	);
}

function getDataScopePlaceholder(
	provider: string | null,
	fieldName: string,
	required: boolean | 'conditional' | undefined,
): string {
	if (required !== false) {
		return 'Missing from configuration';
	}
	if (provider === 'starrocks' && fieldName === 'catalog') {
		return 'All accessible catalogs';
	}
	if (fieldName === 'dataset_id') {
		return 'All accessible datasets';
	}
	if (fieldName === 'schema_name') {
		return 'All accessible schemas';
	}
	return 'Connection default';
}

function isSnowflakeAuthenticationField(fieldName: string): boolean {
	return SNOWFLAKE_AUTH_MODES.some((method) => method.credentialFields.some((candidate) => candidate === fieldName));
}

function toSnowflakeAuthenticationMethod(
	authenticationMethod: 'password' | 'private_key' | 'token',
): SnowflakeAuthMode {
	return authenticationMethod === 'token' ? 'programmatic_access_token' : authenticationMethod;
}

function isRemovableCredentialField(provider: string | null, fieldName: string): boolean {
	return (
		provider !== null &&
		isWarehouseProvider(provider) &&
		getWarehouseCredentialField(provider, fieldName)?.required === false
	);
}

function isSecretCredentialField(provider: string | null, fieldName: string): boolean {
	return (
		!provider ||
		!isWarehouseProvider(provider) ||
		getWarehouseCredentialField(provider, fieldName)?.secret !== false
	);
}
