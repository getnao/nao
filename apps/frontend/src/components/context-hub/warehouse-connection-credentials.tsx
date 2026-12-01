import { requestWarehouseCredentials } from '@nao/shared/tools';
import { getWarehouseCredentialField, isWarehouseProvider } from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TrpcRouter } from '@nao/backend/trpc';
import type { inferRouterOutputs } from '@trpc/server';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { useActiveProjectId } from '@/lib/active-project';
import { invalidateExplorerQueries } from '@/lib/context-explorer-queries';
import { trpc } from '@/main';

const STORED_VALUE_MASK = '••••••••';

export type WarehouseConfigSummary = inferRouterOutputs<TrpcRouter>['project']['getWarehouseConfigSummaries'][number];
type WarehouseConfigField = WarehouseConfigSummary['fields'][number];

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
	const [savedFields, setSavedFields] = useState<Set<string>>(new Set());
	const [saved, setSaved] = useState(false);
	const [draftConfigHash, setDraftConfigHash] = useState<string | null>(null);
	useEffect(() => {
		if (Object.keys(replacements).length === 0) {
			setDraftConfigHash(null);
		}
	}, [replacements]);
	const updateMutation = useMutation({
		...trpc.project.updateWarehouseConnectionCredentials.mutationOptions(),
		onSuccess: async (_data, variables) => {
			setReplacements({});
			setDraftConfigHash(null);
			setSavedFields((current) => new Set([...current, ...Object.keys(variables.values)]));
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

	const clearedFieldNames = new Set(
		summary.fields
			.filter(
				(field) =>
					(field.configured || savedFields.has(field.name)) &&
					!isSecretCredentialField(summary.provider, field.name) &&
					Object.hasOwn(replacements, field.name) &&
					replacements[field.name].length === 0,
			)
			.map((field) => field.name),
	);

	const hasInvalidFields = clearedFieldNames.size > 0;
	const hasChanges = Object.keys(changedValues).length > 0 || hasInvalidFields;
	const isDraftStale = draftConfigHash !== null && draftConfigHash !== summary.configHash;
	const canSave = Object.keys(changedValues).length > 0 && !hasInvalidFields && !isDraftStale;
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
				{summary.fields
					.filter((field) => isVisibleCredentialField(summary.provider, field))
					.map((field) => {
						const isConfigured = field.configured || savedFields.has(field.name);
						const isReplacing = Object.hasOwn(replacements, field.name);
						const isSecret = isSecretCredentialField(summary.provider, field.name);
						return (
							<CredentialField
								key={field.name}
								field={field}
								provider={summary.provider}
								isConfigured={isConfigured}
								isReplacing={isReplacing}
								value={isReplacing ? replacements[field.name] : (field.value ?? '')}
								disabled={updateMutation.isPending}
								onStartReplacing={() => {
									beginDraft();
									setReplacements((current) => ({ ...current, [field.name]: '' }));
								}}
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
										if (!isSecret && value === (field.value ?? '')) {
											delete next[field.name];
										} else {
											next[field.name] = value;
										}
										return next;
									});
								}}
								error={clearedFieldNames.has(field.name) ? 'This field cannot be empty' : null}
							/>
						);
					})}
			</div>
			{updateMutation.error && (
				<Callout
					variant='destructive'
					role='alert'
					className='items-center rounded-lg border-destructive/15 bg-destructive/5 px-3 py-2.5 text-xs [&>svg]:mt-0'
				>
					{updateMutation.error.message}
				</Callout>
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
			{saved && (
				<div
					role='status'
					className='rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-500'
				>
					Warehouse credentials saved.
				</div>
			)}
			<div className='flex justify-end'>
				<Button
					size='sm'
					className='rounded-full'
					onClick={() =>
						updateMutation.mutate({
							connectionName: summary.name,
							configHash: draftConfigHash ?? summary.configHash,
							values: changedValues,
						})
					}
					disabled={!canSave || updateMutation.isPending}
					isLoading={updateMutation.isPending}
				>
					{!updateMutation.isPending && <Check className='size-3.5' />}
					Save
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
	value,
	disabled,
	onStartReplacing,
	onCancelReplacing,
	onChange,
	error,
}: {
	field: WarehouseConfigField;
	provider: string | null;
	isConfigured: boolean;
	isReplacing: boolean;
	value: string;
	disabled: boolean;
	onStartReplacing: () => void;
	onCancelReplacing: () => void;
	onChange: (value: string) => void;
	error: string | null;
}) {
	const inputId = `warehouse-config-${field.name}`;
	const errorId = `${inputId}-error`;
	const definition =
		provider && isWarehouseProvider(provider) ? getWarehouseCredentialField(provider, field.name) : undefined;
	const isSecret = isSecretCredentialField(provider, field.name);
	const showsStoredSecret = isSecret && isConfigured && !isReplacing;
	const displayedValue = showsStoredSecret ? STORED_VALUE_MASK : value;
	const placeholder = isSecret && isReplacing ? 'Enter a new value' : 'Not configured';
	return (
		<div className={definition?.input === 'textarea' ? 'grid gap-2 sm:col-span-2' : 'grid gap-2'}>
			<div className='flex items-center justify-between gap-2'>
				<label htmlFor={inputId} className='text-sm font-medium text-foreground'>
					{field.label}
				</label>
				{showsStoredSecret ? (
					<Button
						variant='ghost'
						size='sm'
						type='button'
						className='h-6 rounded-full px-2 text-xs'
						aria-label={`Replace ${field.label}`}
						onClick={onStartReplacing}
						disabled={disabled}
					>
						Replace
					</Button>
				) : (
					isSecret &&
					isConfigured &&
					isReplacing && (
						<Button
							variant='ghost'
							size='sm'
							type='button'
							className='h-6 rounded-full px-2 text-xs'
							aria-label={`Cancel replacing ${field.label}`}
							onClick={onCancelReplacing}
							disabled={disabled}
						>
							Cancel
						</Button>
					)
				)}
			</div>
			{definition?.input === 'textarea' ? (
				<Textarea
					id={inputId}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? errorId : undefined}
					autoComplete='new-password'
					value={displayedValue}
					onChange={(event) => {
						onChange(event.target.value);
					}}
					onFocus={(event) => {
						if (showsStoredSecret) {
							event.currentTarget.select();
						}
					}}
					placeholder={placeholder}
					className='max-h-40 min-h-32 field-sizing-fixed overflow-y-auto'
					spellCheck={false}
					readOnly={showsStoredSecret}
					disabled={disabled}
				/>
			) : (
				<Input
					key={isSecret ? (showsStoredSecret ? 'stored-secret' : 'secret-replacement') : 'value'}
					id={inputId}
					aria-invalid={error ? true : undefined}
					aria-describedby={error ? errorId : undefined}
					type={isSecret ? 'password' : definition?.input === 'number' ? 'number' : 'text'}
					autoComplete={isSecret ? 'new-password' : 'off'}
					showPasswordToggle={isSecret && !showsStoredSecret && value.length > 0}
					value={displayedValue}
					onChange={(event) => {
						onChange(event.target.value);
					}}
					onFocus={(event) => {
						if (showsStoredSecret) {
							event.currentTarget.select();
						}
					}}
					placeholder={placeholder}
					readOnly={showsStoredSecret}
					disabled={disabled}
				/>
			)}
			{error && (
				<p id={errorId} role='alert' className='text-xs text-destructive'>
					{error}
				</p>
			)}
		</div>
	);
}

function isVisibleCredentialField(provider: string | null, field: WarehouseConfigField): boolean {
	if (!provider || !isWarehouseProvider(provider)) {
		return false;
	}
	const definition = getWarehouseCredentialField(provider, field.name);
	return (
		definition !== undefined &&
		definition.onboarding !== 'hidden' &&
		(field.configured || !definition.authenticationMethod)
	);
}

function isSecretCredentialField(provider: string | null, fieldName: string): boolean {
	return (
		!provider ||
		!isWarehouseProvider(provider) ||
		getWarehouseCredentialField(provider, fieldName)?.secret !== false
	);
}
