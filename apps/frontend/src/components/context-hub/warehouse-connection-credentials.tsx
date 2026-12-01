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
	return <WarehouseConnectionCredentialsForm key={summary.name} summary={summary} onDirtyChange={onDirtyChange} />;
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
	const updateMutation = useMutation({
		...trpc.project.updateWarehouseConnectionCredentials.mutationOptions(),
		onSuccess: async (_data, variables) => {
			setReplacements({});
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
	const changedValues = Object.fromEntries(Object.entries(replacements).filter(([, value]) => value.length > 0));
	const hasChanges = Object.keys(changedValues).length > 0;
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
					.map((field) => (
						<CredentialField
							key={field.name}
							field={field}
							provider={summary.provider}
							isConfigured={field.configured || savedFields.has(field.name)}
							value={replacements[field.name] ?? field.value ?? ''}
							disabled={updateMutation.isPending}
							onChange={(value) => {
								setSaved(false);
								setReplacements((current) => {
									const next = { ...current };
									if (value === (field.value ?? '')) {
										delete next[field.name];
									} else {
										next[field.name] = value;
									}
									return next;
								});
							}}
						/>
					))}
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
							configHash: summary.configHash,
							values: changedValues,
						})
					}
					disabled={!hasChanges || updateMutation.isPending}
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
	value,
	disabled,
	onChange,
}: {
	field: WarehouseConfigField;
	provider: string | null;
	isConfigured: boolean;
	value: string;
	disabled: boolean;
	onChange: (value: string) => void;
}) {
	const inputId = `warehouse-config-${field.name}`;
	const definition =
		provider && isWarehouseProvider(provider) ? getWarehouseCredentialField(provider, field.name) : undefined;
	const isSecret = definition?.secret ?? true;
	const showsStoredSecret = isSecret && isConfigured && value.length === 0;
	const displayedValue = showsStoredSecret ? STORED_VALUE_MASK : value;
	const placeholder = isSecret && isConfigured ? 'Enter a new value to replace' : 'Not configured';
	const handleChange = (nextValue: string) => {
		onChange(showsStoredSecret ? nextValue.replaceAll('•', '') : nextValue);
	};
	return (
		<div className={definition?.input === 'textarea' ? 'grid gap-2 sm:col-span-2' : 'grid gap-2'}>
			<div className='flex items-center justify-between gap-2'>
				<label htmlFor={inputId} className='text-sm font-medium text-foreground'>
					{field.label}
				</label>
			</div>
			{definition?.input === 'textarea' ? (
				<Textarea
					id={inputId}
					autoComplete='new-password'
					value={displayedValue}
					onChange={(event) => {
						handleChange(event.target.value);
					}}
					onFocus={(event) => {
						if (showsStoredSecret) {
							event.currentTarget.select();
						}
					}}
					placeholder={placeholder}
					className='max-h-40 min-h-32 field-sizing-fixed overflow-y-auto'
					spellCheck={false}
					disabled={disabled}
				/>
			) : (
				<Input
					id={inputId}
					type={isSecret ? 'password' : definition?.input === 'number' ? 'number' : 'text'}
					autoComplete={isSecret ? 'new-password' : 'off'}
					showPasswordToggle={isSecret && !showsStoredSecret && value.length > 0}
					value={displayedValue}
					onChange={(event) => {
						handleChange(event.target.value);
					}}
					onFocus={(event) => {
						if (showsStoredSecret) {
							event.currentTarget.select();
						}
					}}
					placeholder={placeholder}
					disabled={disabled}
				/>
			)}
		</div>
	);
}

function isVisibleCredentialField(provider: string | null, field: WarehouseConfigField): boolean {
	if (!provider || !isWarehouseProvider(provider)) {
		return false;
	}
	const definition = getWarehouseCredentialField(provider, field.name);
	return definition !== undefined && (field.configured || !definition.authenticationMethod);
}
