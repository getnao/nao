import { requestWarehouseCredentials } from '@nao/shared/tools';
import { getWarehouseCredentialField, isWarehouseProvider } from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { Check, Loader2 } from 'lucide-react';
import { useEffect, useState } from 'react';
import type { TrpcRouter } from '@nao/backend/trpc';
import type { inferRouterOutputs } from '@trpc/server';

import { Button } from '@/components/ui/button';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { ErrorMessage } from '@/components/ui/error-message';
import { Input } from '@/components/ui/input';
import { SettingsCard } from '@/components/ui/settings-card';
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
		<SettingsCard
			title='Warehouse credentials'
			description={`Enter the ${providerLabel} connection details you want to add or replace.`}
			action={
				hasChanges ? (
					<Button
						size='sm'
						onClick={() =>
							updateMutation.mutate({
								connectionName: summary.name,
								configHash: summary.configHash,
								values: changedValues,
							})
						}
						disabled={updateMutation.isPending}
					>
						{updateMutation.isPending ? (
							<Loader2 className='size-3.5 animate-spin' />
						) : (
							<Check className='size-3.5' />
						)}
						Save
					</Button>
				) : undefined
			}
		>
			<div className='flex items-center gap-2 text-sm text-muted-foreground'>
				<DatabaseIcon dialect={summary.provider ?? undefined} className='size-4 shrink-0' />
				<span className='text-foreground'>{providerLabel}</span>
			</div>
			<div className='grid gap-4'>
				{summary.fields
					.filter((field) => isVisibleCredentialField(summary.provider, field))
					.map((field) => (
						<CredentialField
							key={field.name}
							field={field}
							provider={summary.provider}
							isConfigured={field.configured || savedFields.has(field.name)}
							value={replacements[field.name] ?? ''}
							disabled={updateMutation.isPending}
							onChange={(value) => {
								setSaved(false);
								setReplacements((current) => ({ ...current, [field.name]: value }));
							}}
						/>
					))}
			</div>
			{updateMutation.error && <ErrorMessage message={updateMutation.error.message} />}
			{saved && (
				<div
					role='status'
					className='rounded-md border border-emerald-500/30 bg-emerald-500/10 px-3 py-2 text-sm text-emerald-600 dark:text-emerald-500'
				>
					Warehouse credentials saved.
				</div>
			)}
		</SettingsCard>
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
	const inputType =
		provider && isWarehouseProvider(provider)
			? getWarehouseCredentialField(provider, field.name)?.input
			: undefined;
	return (
		<div className='grid gap-1.5'>
			<div className='flex items-center justify-between gap-2'>
				<label htmlFor={inputId} className='text-sm font-medium text-foreground'>
					{field.label}
				</label>
			</div>
			{inputType === 'textarea' ? (
				<Textarea
					id={inputId}
					autoComplete='new-password'
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder={isConfigured ? STORED_VALUE_MASK : 'Not configured'}
					className='min-h-32 font-mono'
					spellCheck={false}
					disabled={disabled}
				/>
			) : (
				<Input
					id={inputId}
					type='password'
					autoComplete='new-password'
					value={value}
					onChange={(event) => onChange(event.target.value)}
					placeholder={isConfigured ? STORED_VALUE_MASK : 'Not configured'}
					className='font-mono'
					disabled={disabled}
				/>
			)}
		</div>
	);
}

function isVisibleCredentialField(provider: string | null, field: WarehouseConfigField): boolean {
	if (!provider || !isWarehouseProvider(provider)) {
		return true;
	}
	return field.configured || !getWarehouseCredentialField(provider, field.name)?.authenticationMethod;
}
