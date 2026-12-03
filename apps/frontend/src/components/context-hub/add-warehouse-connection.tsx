import { WAREHOUSE_PROVIDER_LABELS, WAREHOUSE_PROVIDERS } from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { CircleAlert, DatabasePlus, Terminal } from 'lucide-react';
import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { WarehouseProvider } from '@nao/shared/warehouse-credentials';

import type { WarehouseCredentialsFormValues } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { buildWarehouseCredentials } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { WarehouseCredentialsForm } from '@/components/tool-calls/onboarding/warehouse-credentials-form';
import { Button } from '@/components/ui/button';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Spinner } from '@/components/ui/spinner';
import { trpc } from '@/main';

interface EditingWarehouseConnectionDraft {
	status: 'editing';
	provider: WarehouseProvider | null;
	credentials?: WarehouseCredentialsFormValues;
}

export interface PendingWarehouseConnectionDraft {
	status: 'syncing';
	provider: WarehouseProvider;
	connectionName: string;
	syncRunId: string | null;
}

export type WarehouseConnectionDraft = EditingWarehouseConnectionDraft | PendingWarehouseConnectionDraft;

export interface WarehouseConnectionSyncRun {
	id: string;
	status: 'queued' | 'running' | 'succeeded' | 'failed' | 'cancelled' | 'completed_with_errors';
	logs: string;
	error: string | null;
}

export function AddWarehouseConnection({
	configHash,
	draft,
	syncRun,
	syncError,
	onDraftChange,
}: {
	configHash: string;
	draft: WarehouseConnectionDraft;
	syncRun: WarehouseConnectionSyncRun | null;
	syncError: string | null;
	onDraftChange: Dispatch<SetStateAction<WarehouseConnectionDraft | null>>;
}) {
	const queryClient = useQueryClient();
	const createConnection = useMutation({
		...trpc.project.createWarehouseConnection.mutationOptions(),
		onSuccess: async ({ connectionName, syncRun: startedSyncRun }) => {
			if (draft.status !== 'editing' || !draft.provider) {
				return;
			}
			onDraftChange({
				status: 'syncing',
				provider: draft.provider,
				connectionName,
				syncRunId: startedSyncRun?.id ?? null,
			});
			await queryClient.invalidateQueries({
				queryKey: trpc.project.getWarehouseConfigSummaries.queryKey(),
			});
		},
	});
	const retrySync = useMutation({
		...trpc.projectSync.start.mutationOptions(),
		onSuccess: async (startedSyncRun) => {
			onDraftChange((current) =>
				current?.status === 'syncing' ? { ...current, syncRunId: startedSyncRun.id } : current,
			);
			await queryClient.invalidateQueries({ queryKey: trpc.projectSync.getStatus.queryKey() });
		},
	});
	const updateCredentials = useCallback(
		(credentials: WarehouseCredentialsFormValues) => {
			onDraftChange((current) => (current?.status === 'editing' ? { ...current, credentials } : current));
		},
		[onDraftChange],
	);
	const connect = async (values: WarehouseCredentialsFormValues) => {
		if (draft.status !== 'editing' || !draft.provider) {
			return;
		}
		try {
			await createConnection.mutateAsync({
				provider: draft.provider,
				credentials: buildWarehouseCredentials(draft.provider, values),
				configHash,
			});
		} catch {
			return;
		}
	};

	if (draft.status === 'syncing') {
		return (
			<WarehouseConnectionSyncProgress
				draft={draft}
				run={syncRun}
				error={syncError ?? retrySync.error?.message ?? null}
				isRetrying={retrySync.isPending}
				onRetry={() => retrySync.mutate()}
			/>
		);
	}

	return (
		<section aria-label='Add warehouse connection' className='flex flex-col gap-5'>
			<div className='flex min-w-0 items-center gap-3'>
				<div className='flex size-10 shrink-0 items-center justify-center rounded-lg border border-violet/20 bg-violet/10 text-primary'>
					{draft.provider ? (
						<DatabaseIcon dialect={draft.provider} className='size-5' />
					) : (
						<DatabasePlus className='size-5' />
					)}
				</div>
				<div className='min-w-0'>
					<h2 className='font-borna text-lg font-medium tracking-tight text-foreground'>
						Add {draft.provider ? WAREHOUSE_PROVIDER_LABELS[draft.provider] : 'warehouse'} connection
					</h2>
					<p className='text-xs text-muted-foreground'>
						Credentials are sent securely to nao and are never shared with the agent.
					</p>
				</div>
			</div>

			<div className='grid gap-2'>
				<label htmlFor='new-warehouse-provider' className='text-sm font-medium text-foreground'>
					Provider
				</label>
				<Select
					value={draft.provider ?? ''}
					onValueChange={(value) =>
						onDraftChange((current) =>
							current?.status === 'editing'
								? {
										...current,
										provider: value as WarehouseProvider,
										credentials: undefined,
									}
								: current,
						)
					}
				>
					<SelectTrigger id='new-warehouse-provider' className='w-full max-w-xs'>
						<SelectValue placeholder='Select a provider' />
					</SelectTrigger>
					<SelectContent>
						{WAREHOUSE_PROVIDERS.map((warehouseProvider) => (
							<SelectItem key={warehouseProvider} value={warehouseProvider}>
								{WAREHOUSE_PROVIDER_LABELS[warehouseProvider]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{draft.provider && (
				<WarehouseCredentialsForm
					key={draft.provider}
					provider={draft.provider}
					onSubmit={connect}
					isValidating={createConnection.isPending}
					isPending={false}
					error={createConnection.error}
					initialValues={draft.credentials}
					onValuesChange={updateCredentials}
					submitHint='Connecting this warehouse will automatically sync your project.'
				/>
			)}
		</section>
	);
}

function WarehouseConnectionSyncProgress({
	draft,
	run,
	error,
	isRetrying,
	onRetry,
}: {
	draft: PendingWarehouseConnectionDraft;
	run: WarehouseConnectionSyncRun | null;
	error: string | null;
	isRetrying: boolean;
	onRetry: () => void;
}) {
	const isActive =
		isRetrying || (draft.syncRunId !== null && (!run || run.status === 'queued' || run.status === 'running'));
	const hasFailed =
		!isRetrying &&
		(draft.syncRunId === null ||
			run?.status === 'failed' ||
			run?.status === 'cancelled' ||
			run?.status === 'completed_with_errors' ||
			error !== null);
	const statusLabel = isRetrying
		? 'Restarting sync'
		: run?.status === 'queued'
			? 'Waiting to sync'
			: run?.status === 'running'
				? 'Syncing project'
				: run?.status === 'completed_with_errors'
					? 'Sync completed with errors'
					: run?.status === 'cancelled'
						? 'Sync cancelled'
						: hasFailed
							? 'Sync failed'
							: 'Checking sync status';
	const logs = run?.logs || (isActive ? 'Waiting for sync output...' : 'No sync logs are available.');

	return (
		<section aria-label='Warehouse connection sync' className='flex flex-col gap-5'>
			<div className='flex min-w-0 items-center gap-3'>
				<div className='flex size-10 shrink-0 items-center justify-center rounded-lg border border-violet/20 bg-violet/10 text-primary'>
					<DatabaseIcon dialect={draft.provider} className='size-5' />
				</div>
				<div className='min-w-0'>
					<h2 className='font-borna text-lg font-medium tracking-tight text-foreground'>
						Adding {WAREHOUSE_PROVIDER_LABELS[draft.provider]} connection
					</h2>
					<p className='text-xs text-muted-foreground'>
						The connection is saved and will be ready after this sync succeeds.
					</p>
				</div>
			</div>

			<div className='min-w-0 overflow-hidden rounded-md border border-white/10 bg-zinc-950 shadow-sm'>
				<div className='flex items-center justify-between gap-2 border-b border-white/10 px-3 py-2'>
					<div className='flex min-w-0 items-center gap-1.5 text-xs text-zinc-400'>
						<Terminal className='size-3.5' />
						nao sync
					</div>
					<div className='flex shrink-0 items-center gap-1.5 text-xs'>
						{hasFailed ? (
							<CircleAlert className='size-3.5 text-red-400' />
						) : (
							<Spinner className='size-3.5 text-violet opacity-100' />
						)}
						<span className={hasFailed ? 'text-red-400' : 'text-zinc-400'}>{statusLabel}</span>
					</div>
				</div>
				<pre
					className='h-60 min-h-20 w-full max-w-full resize-y overflow-auto whitespace-pre-wrap p-3 font-mono text-[11px] leading-relaxed text-zinc-300'
					aria-live='polite'
				>
					{logs}
				</pre>
			</div>

			{(error ?? run?.error) && (
				<p role='alert' className='text-sm text-destructive'>
					{error ?? run?.error}
				</p>
			)}
			{hasFailed && (
				<div>
					<Button type='button' variant='secondary' isLoading={isRetrying} onClick={onRetry}>
						Retry sync
					</Button>
				</div>
			)}
		</section>
	);
}
