import { WAREHOUSE_PROVIDER_LABELS, WAREHOUSE_PROVIDERS } from '@nao/shared/warehouse-credentials';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { DatabasePlus } from 'lucide-react';
import { useCallback } from 'react';
import type { Dispatch, SetStateAction } from 'react';
import type { WarehouseProvider } from '@nao/shared/warehouse-credentials';

import type { WarehouseCredentialsFormValues } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { buildWarehouseCredentials } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { WarehouseCredentialsForm } from '@/components/tool-calls/onboarding/warehouse-credentials-form';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { trpc } from '@/main';

export interface WarehouseConnectionDraft {
	provider: WarehouseProvider | null;
	credentials?: WarehouseCredentialsFormValues;
}

export function AddWarehouseConnection({
	configHash,
	draft,
	onDraftChange,
}: {
	configHash: string;
	draft: WarehouseConnectionDraft;
	onDraftChange: Dispatch<SetStateAction<WarehouseConnectionDraft | null>>;
}) {
	const queryClient = useQueryClient();
	const createConnection = useMutation({
		...trpc.project.createWarehouseConnection.mutationOptions(),
		onSuccess: async () => {
			onDraftChange(null);
			await queryClient.invalidateQueries({
				queryKey: trpc.project.getWarehouseConfigSummaries.queryKey(),
			});
		},
	});
	const updateCredentials = useCallback(
		(credentials: WarehouseCredentialsFormValues) => {
			onDraftChange((current) => (current ? { ...current, credentials } : current));
		},
		[onDraftChange],
	);
	const connect = async (values: WarehouseCredentialsFormValues) => {
		if (!draft.provider) {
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
							current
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
