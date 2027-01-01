import { WAREHOUSE_PROVIDER_LABELS, WAREHOUSE_PROVIDERS } from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DatabasePlus, Terminal } from 'lucide-react';
import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { WarehouseProvider } from '@nao/shared/warehouse-credentials';

import type { WarehouseCredentialsFormValues } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { buildWarehouseCredentials } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { WarehouseCredentialsForm } from '@/components/tool-calls/onboarding/warehouse-credentials-form';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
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
	credentials?: WarehouseCredentialsFormValues;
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
	onDirtyChange,
}: {
	configHash: string;
	draft: WarehouseConnectionDraft;
	syncRun: WarehouseConnectionSyncRun | null;
	syncError: string | null;
	onDraftChange: Dispatch<SetStateAction<WarehouseConnectionDraft | null>>;
	onDirtyChange: (isDirty: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const createConnection = useMutation({
		...trpc.project.createWarehouseConnection.mutationOptions(),
		onSuccess: async ({ connectionName, syncRun: startedSyncRun }) => {
			if (draft.status !== 'editing' || !draft.provider) {
				return;
			}
			onDirtyChange(false);
			onDraftChange({
				status: 'syncing',
				provider: draft.provider,
				connectionName,
				syncRunId: startedSyncRun?.id ?? null,
				credentials: draft.credentials,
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
			if (draft.status !== 'editing') {
				return;
			}
			onDirtyChange(true);
			onDraftChange((current) => (current?.status === 'editing' ? { ...current, credentials } : current));
		},
		[draft.status, onDirtyChange, onDraftChange],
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
	const isSyncing = draft.status === 'syncing';
	const syncFailure =
		isSyncing &&
		(draft.syncRunId === null ||
			syncRun?.status === 'failed' ||
			syncRun?.status === 'cancelled' ||
			syncRun?.status === 'completed_with_errors' ||
			syncError !== null ||
			retrySync.isError);
	const formError = isSyncing
		? syncFailure
			? {
					message:
						syncError ??
						retrySync.error?.message ??
						syncRun?.error ??
						'The connection was saved, but its sync did not finish.',
				}
			: null
		: createConnection.error;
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
						{isSyncing ? 'Adding' : 'Add'}{' '}
						{draft.provider ? WAREHOUSE_PROVIDER_LABELS[draft.provider] : 'warehouse'} connection
					</h2>
					<p className='text-xs text-muted-foreground'>
						{isSyncing
							? 'The connection is saved and will be ready after this sync succeeds.'
							: 'Credentials are sent securely to nao and are never shared with the agent.'}
					</p>
				</div>
			</div>

			<div className='grid gap-2'>
				<label htmlFor='new-warehouse-provider' className='text-sm font-medium text-foreground'>
					Provider
				</label>
				<Select
					value={draft.provider ?? ''}
					disabled={isSyncing || createConnection.isPending}
					onValueChange={(value) => {
						onDirtyChange(true);
						onDraftChange((current) =>
							current?.status === 'editing'
								? {
										...current,
										provider: value as WarehouseProvider,
										credentials: undefined,
									}
								: current,
						);
					}}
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
					onSubmit={isSyncing ? undefined : connect}
					onSubmitAction={
						isSyncing
							? async () => {
									await retrySync.mutateAsync();
								}
							: undefined
					}
					isValidating={!isSyncing && createConnection.isPending}
					isPending={isSyncing && (!syncFailure || retrySync.isPending)}
					isDisabled={isSyncing}
					submitDisabled={isSyncing ? false : undefined}
					error={formError}
					initialValues={draft.credentials}
					onValuesChange={updateCredentials}
					submitHint={
						isSyncing ? undefined : 'Connecting this warehouse will automatically sync your project.'
					}
					submitLabel={isSyncing ? 'Retry sync' : 'Connect'}
					pendingLabel='Syncing…'
				/>
			)}
			{isSyncing && (
				<WarehouseConnectionSyncLogs
					draft={draft}
					run={syncRun}
					error={syncError ?? retrySync.error?.message ?? null}
					isRetrying={retrySync.isPending}
				/>
			)}
		</section>
	);
}

function WarehouseConnectionSyncLogs({
	draft,
	run,
	error,
	isRetrying,
}: {
	draft: PendingWarehouseConnectionDraft;
	run: WarehouseConnectionSyncRun | null;
	error: string | null;
	isRetrying: boolean;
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
	const logs = run?.logs || (isActive ? 'Waiting for sync output...' : 'No sync logs are available.');

	return (
		<details open={hasFailed} className='group'>
			<summary className='flex cursor-pointer list-none items-center gap-2 text-xs text-muted-foreground hover:text-foreground'>
				<Terminal className='size-3.5' />
				<span>View nao sync logs</span>
			</summary>
			<pre
				className='mt-2 max-h-60 overflow-auto whitespace-pre-wrap rounded-md bg-muted/50 p-3 font-mono text-[10px] leading-relaxed text-muted-foreground'
				aria-live='polite'
			>
				{logs}
			</pre>
		</details>
	);
}
