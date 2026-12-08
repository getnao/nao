import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Database, Loader2, Pencil, Plus, Trash2, XCircle } from 'lucide-react';
import { requestWarehouseCredentials } from '@nao/shared/tools';

import { WarehouseCredentialsForm } from '@/components/tool-calls/onboarding/warehouse-credentials-form';
import {
	buildWarehouseCredentials,
	getWarehouseCredentialsDefaults,
} from '@/components/tool-calls/onboarding/warehouse-credentials';
import type { WarehouseCredentialsFormValues } from '@/components/tool-calls/onboarding/warehouse-credentials';
import { SQL_PROVIDER_SETTINGS } from '@/components/tool-calls/onboarding/warehouse-provider-config';
import type { SqlProvider } from '@/components/tool-calls/onboarding/warehouse-provider-config';
import {
	AlertDialog,
	AlertDialogAction,
	AlertDialogCancel,
	AlertDialogContent,
	AlertDialogDescription,
	AlertDialogFooter,
	AlertDialogHeader,
	AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Button } from '@/components/ui/button';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorMessage } from '@/components/ui/error-message';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsCard } from '@/components/ui/settings-card';
import { Skeleton } from '@/components/ui/skeleton';
import { trpc } from '@/main';
import { useLocale } from '@/contexts/locale.provider';

type DatabaseConnection = {
	name: string;
	provider: string;
	database: string | null;
	host: string | null;
	port: number | null;
	credentials: Record<string, unknown>;
	editable: boolean;
};

type ConnectionTestStatus = 'idle' | 'testing' | 'success' | 'error';

const SQL_PROVIDERS = Object.keys(SQL_PROVIDER_SETTINGS) as SqlProvider[];

// 复用引导流程中的数据库表单，保持供应商字段和控件样式一致。
export function DatabaseConnectionsSection({ isAdmin }: { isAdmin: boolean }) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const connectionsQuery = useQuery({
		...trpc.project.getDatabaseConnections.queryOptions(),
		enabled: isAdmin,
	});
	const testMutation = useMutation(trpc.project.testDatabaseConnection.mutationOptions());
	const saveMutation = useMutation({
		...trpc.project.saveDatabaseConnection.mutationOptions(),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: trpc.project.getDatabaseConnections.queryKey() }),
				queryClient.invalidateQueries({ queryKey: trpc.project.getEnvVars.queryKey() }),
				queryClient.invalidateQueries({ queryKey: trpc.project.getMissingEnvVars.queryKey() }),
			]);
			setEditorOpen(false);
		},
	});
	const deleteMutation = useMutation({
		...trpc.project.deleteDatabaseConnection.mutationOptions(),
		onSuccess: async () => {
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: trpc.project.getDatabaseConnections.queryKey() }),
				queryClient.invalidateQueries({ queryKey: trpc.project.getEnvVars.queryKey() }),
				queryClient.invalidateQueries({ queryKey: trpc.project.getMissingEnvVars.queryKey() }),
			]);
		},
	});

	const [editorOpen, setEditorOpen] = useState(false);
	const [deleteTarget, setDeleteTarget] = useState<DatabaseConnection | null>(null);
	const [editing, setEditing] = useState<DatabaseConnection | null>(null);
	const [provider, setProvider] = useState<SqlProvider>('postgres');
	const [name, setName] = useState('');
	const [values, setValues] = useState<WarehouseCredentialsFormValues>(() =>
		getWarehouseCredentialsDefaults('postgres'),
	);
	const [schemas, setSchemas] = useState<string[]>([]);
	const [testedFingerprint, setTestedFingerprint] = useState('');
	const [formError, setFormError] = useState<string | null>(null);
	const [testStatus, setTestStatus] = useState<ConnectionTestStatus>('idle');
	const [lastTestFingerprint, setLastTestFingerprint] = useState('');

	const fingerprint = useMemo(() => JSON.stringify({ name, provider, values }), [name, provider, values]);
	const isTested = testStatus === 'success' && testedFingerprint.length > 0 && testedFingerprint === fingerprint;

	if (!isAdmin) {
		return null;
	}

	const openNewEditor = () => {
		setEditing(null);
		setProvider('postgres');
		setName('');
		setValues(getWarehouseCredentialsDefaults('postgres'));
		setSchemas([]);
		setTestedFingerprint('');
		setLastTestFingerprint('');
		setTestStatus('idle');
		setFormError(null);
		testMutation.reset();
		saveMutation.reset();
		setEditorOpen(true);
	};

	const openEditEditor = (connection: DatabaseConnection) => {
		if (!connection.editable || !isSupportedSqlProvider(connection.provider)) {
			return;
		}
		setEditing(connection);
		setProvider(connection.provider);
		setName(connection.name);
		setValues(toFormValues(connection.provider, connection.credentials));
		setSchemas([]);
		setTestedFingerprint('');
		setLastTestFingerprint('');
		setTestStatus('idle');
		setFormError(null);
		testMutation.reset();
		saveMutation.reset();
		setEditorOpen(true);
	};

	const handleTest = async (formValues: WarehouseCredentialsFormValues) => {
		const requestFingerprint = JSON.stringify({ name, provider, values: formValues });
		setValues(formValues);
		setSchemas([]);
		setFormError(null);
		setTestedFingerprint('');
		setLastTestFingerprint(requestFingerprint);
		setTestStatus('testing');
		try {
			const result = await testMutation.mutateAsync({
				name,
				existingName: editing?.name,
				provider,
				credentials: buildWarehouseCredentials(provider, formValues),
			});
			setSchemas(result.schemas.map(({ schema }) => schema));
			setTestedFingerprint(requestFingerprint);
			setTestStatus('success');
		} catch (error) {
			setFormError(getErrorMessage(error));
			setTestStatus('error');
		}
	};

	const handleSave = () => {
		if (!isTested) {
			return;
		}
		setFormError(null);
		saveMutation.mutate({
			name,
			existingName: editing?.name,
			provider,
			credentials: buildWarehouseCredentials(provider, values),
		});
	};

	const handleValuesChange = (nextValues: WarehouseCredentialsFormValues) => {
		setValues(nextValues);
		const nextFingerprint = JSON.stringify({ name, provider, values: nextValues });
		if (lastTestFingerprint && lastTestFingerprint !== nextFingerprint) {
			setTestedFingerprint('');
			setLastTestFingerprint('');
			setSchemas([]);
			setTestStatus('idle');
			setFormError(null);
		}
	};

	const handleProviderChange = (nextProvider: string) => {
		if (!isSupportedSqlProvider(nextProvider)) {
			return;
		}
		setProvider(nextProvider);
		setValues(getWarehouseCredentialsDefaults(nextProvider));
		setSchemas([]);
		setTestedFingerprint('');
		setLastTestFingerprint('');
		setTestStatus('idle');
		setFormError(null);
	};

	return (
		<>
			<SettingsCard
				title={t('Database connections')}
				description={t('Manage the databases nao can query for this project.')}
				action={
					<Button size='sm' onClick={openNewEditor}>
						<Plus className='size-3.5' />
						{t('Add database')}
					</Button>
				}
			>
				{connectionsQuery.isLoading ? (
					<div className='grid gap-3'>
						<Skeleton className='h-14 w-full' />
						<Skeleton className='h-14 w-full' />
					</div>
				) : connectionsQuery.error ? (
					<ErrorMessage message={t(connectionsQuery.error.message)} />
				) : (connectionsQuery.data ?? []).length === 0 ? (
					<div className='flex items-center gap-2 text-sm text-muted-foreground'>
						<Database className='size-4' />
						{t('No database connections configured.')}
					</div>
				) : (
					<div className='divide-y divide-border'>
						{connectionsQuery.data?.map((connection) => {
							const canEdit = connection.editable && isSupportedSqlProvider(connection.provider);
							const providerLabel =
								requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS[
									connection.provider as SqlProvider
								] ?? connection.provider;
							return (
								<div
									key={connection.name}
									className='flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0'
								>
									<DatabaseIcon
										dialect={connection.provider}
										className='size-4 shrink-0 text-muted-foreground'
									/>
									<div className='min-w-0 flex-1'>
										<p className='truncate text-sm font-medium text-foreground'>
											{connection.name}
										</p>
										<p className='truncate text-xs text-muted-foreground'>
											{providerLabel}
											{connection.database ? ` · ${connection.database}` : ''}
											{connection.host
												? ` · ${connection.host}${connection.port ? `:${connection.port}` : ''}`
												: ''}
										</p>
										{!canEdit && (
											<p className='mt-1 text-xs text-muted-foreground'>
												{t('This connection uses options that the form cannot edit.')}
											</p>
										)}
									</div>
									<div className='flex gap-1'>
										{canEdit && (
											<Button
												variant='ghost'
												size='icon'
												aria-label={t('Edit')}
												onClick={() => openEditEditor(connection)}
											>
												<Pencil className='size-4' />
											</Button>
										)}
										<Button
											variant='ghost'
											size='icon'
											aria-label={t('Delete')}
											onClick={() => {
												deleteMutation.reset();
												setDeleteTarget(connection);
											}}
											disabled={deleteMutation.isPending}
										>
											<Trash2 className='size-4 text-destructive' />
										</Button>
									</div>
								</div>
							);
						})}
					</div>
				)}
				{deleteMutation.error && <ErrorMessage message={t(deleteMutation.error.message)} />}
			</SettingsCard>

			<Dialog open={editorOpen} onOpenChange={setEditorOpen}>
				<DialogContent className='max-h-[90vh] overflow-y-auto sm:max-w-2xl'>
					<DialogHeader>
						<DialogTitle>{t(editing ? 'Edit database connection' : 'Add database connection')}</DialogTitle>
						<DialogDescription>
							{t('Connection details are stored with the project configuration.')}
						</DialogDescription>
					</DialogHeader>

					<div className='grid gap-4'>
						<div className='grid gap-1.5'>
							<label htmlFor='database-connection-name' className='text-sm font-medium'>
								{t('Display name')}
							</label>
							<Input
								id='database-connection-name'
								value={name}
								maxLength={64}
								placeholder={t('analytics_readonly')}
								disabled={testMutation.isPending || saveMutation.isPending}
								onChange={(event) => {
									setName(event.target.value);
									setSchemas([]);
									setTestedFingerprint('');
									setLastTestFingerprint('');
									setTestStatus('idle');
									setFormError(null);
								}}
							/>
							<p className='text-xs text-muted-foreground'>
								{t('Use letters, numbers, hyphens, underscores, and Unicode letters.')}
							</p>
						</div>

						<div className='grid gap-1.5'>
							<label htmlFor='database-connection-provider' className='text-sm font-medium'>
								{t('Database type')}
							</label>
							<Select
								value={provider}
								onValueChange={handleProviderChange}
								disabled={Boolean(editing) || testMutation.isPending || saveMutation.isPending}
							>
								<SelectTrigger id='database-connection-provider'>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{SQL_PROVIDERS.map((item) => (
										<SelectItem key={item} value={item}>
											{t(requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS[item])}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						</div>

						<WarehouseCredentialsForm
							key={`${provider}:${editing?.name ?? 'new'}`}
							provider={provider}
							initialValues={values}
							onValuesChange={handleValuesChange}
							onSubmit={handleTest}
							isValidating={testMutation.isPending}
							isPending={saveMutation.isPending}
							error={null}
							schemaOptions={schemas}
							submitLabel='Test connection'
							allowStoredSecrets={Boolean(editing)}
							pendingLabel='Saving…'
							allowInvalidSubmit
						/>

						{testStatus === 'idle' && (
							<p className='text-xs text-muted-foreground' role='status'>
								{t('Test the connection before saving.')}
							</p>
						)}
						{testStatus === 'testing' && (
							<div
								className='flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm text-muted-foreground'
								role='status'
								aria-live='polite'
							>
								<Loader2 className='size-4 animate-spin' />
								{t('Testing database connection…')}
							</div>
						)}
						{isTested && (
							<div className='flex items-center gap-2 rounded-lg border border-border bg-muted/30 px-3 py-2 text-sm'>
								<Check className='size-4 text-emerald-500' />
								<span>
									{t('Connection successful')}
									{schemas.length
										? ` · ${t('{count} schemas found').replace('{count}', String(schemas.length))}`
										: ''}
								</span>
							</div>
						)}
						{testStatus === 'error' && (
							<div
								className='flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive'
								role='alert'
							>
								<XCircle className='mt-0.5 size-4 shrink-0' />
								<div className='grid gap-1'>
									<p className='font-medium'>{t('Connection test failed.')}</p>
									{formError && <p className='break-words'>{t(formError)}</p>}
								</div>
							</div>
						)}
						{saveMutation.error && <ErrorMessage message={t(saveMutation.error.message)} />}

						<div className='flex justify-end gap-2 border-t border-border pt-4'>
							<Button variant='ghost' type='button' onClick={() => setEditorOpen(false)}>
								{t('Cancel')}
							</Button>
							<Button type='button' onClick={handleSave} disabled={!isTested || saveMutation.isPending}>
								{saveMutation.isPending ? (
									<Loader2 className='size-4 animate-spin' />
								) : (
									<Check className='size-4' />
								)}
								{t('Save')}
							</Button>
						</div>
					</div>
				</DialogContent>
			</Dialog>

			<AlertDialog
				open={deleteTarget !== null}
				onOpenChange={(open) => {
					if (!open && !deleteMutation.isPending) {
						setDeleteTarget(null);
					}
				}}
			>
				<AlertDialogContent>
					<AlertDialogHeader>
						<AlertDialogTitle>{t('Delete database connection?')}</AlertDialogTitle>
						<AlertDialogDescription>
							{t('This will permanently remove “{name}” from this project.').replace(
								'{name}',
								deleteTarget?.name ?? '',
							)}
						</AlertDialogDescription>
					</AlertDialogHeader>
					{deleteMutation.error && <ErrorMessage message={t(deleteMutation.error.message)} />}
					<AlertDialogFooter>
						<AlertDialogCancel disabled={deleteMutation.isPending}>{t('Cancel')}</AlertDialogCancel>
						<AlertDialogAction
							variant='destructive'
							isLoading={deleteMutation.isPending}
							onClick={(event) => {
								event.preventDefault();
								if (deleteTarget) {
									deleteMutation.mutate(
										{ name: deleteTarget.name },
										{
											onSuccess: () => setDeleteTarget(null),
										},
									);
								}
							}}
						>
							{t('Delete')}
						</AlertDialogAction>
					</AlertDialogFooter>
				</AlertDialogContent>
			</AlertDialog>
		</>
	);
}

function toFormValues(provider: SqlProvider, credentials: Record<string, unknown>): WarehouseCredentialsFormValues {
	const defaults = getWarehouseCredentialsDefaults(provider);
	const stringValue = (...keys: string[]) => {
		for (const key of keys) {
			const value = credentials[key];
			if (typeof value === 'string') {
				return value;
			}
			if (typeof value === 'number') {
				return String(value);
			}
		}
		return '';
	};
	const boolValue = (key: string) => credentials[key] === true;
	const sshTunnel = isRecord(credentials.sshTunnel) ? credentials.sshTunnel : {};

	const values: WarehouseCredentialsFormValues = {
		...defaults,
		host: stringValue('host', 'serverHostname') || defaults.host,
		port: stringValue('port') || defaults.port,
		database: stringValue('database', 'schemaName'),
		user: stringValue('user', 'username'),
		password: '',
		privateKey: '',
		privateKeyPassphrase: '',
		schemaName: stringValue('schemaName'),
		protocol: stringValue('protocol') === 'native' ? 'native' : 'http',
		secure: boolValue('secure'),
		warehouse: stringValue('warehouse'),
		accountId: stringValue('accountId'),
		serverHostname: stringValue('serverHostname'),
		httpPath: stringValue('httpPath'),
		accessToken: '',
		catalog: stringValue('catalog'),
		httpScheme: stringValue('httpScheme') === 'https' ? 'https' : 'http',
		driver: stringValue('driver'),
		gcpProjectId: stringValue('projectId'),
		datasetId: stringValue('datasetId'),
		serviceAccountJson: '',
		location: stringValue('location'),
		clientId: stringValue('clientId'),
		clientSecret: '',
		authMode: stringValue('authMode') || defaults.authMode,
		tenantId: stringValue('tenantId'),
		awsRegion: stringValue('regionName'),
		s3StagingDirectory: stringValue('s3StagingDir'),
		workgroupName: stringValue('workGroup') || defaults.workgroupName,
		awsAccessKeyId: stringValue('awsAccessKeyId'),
		awsSecretAccessKey: '',
		awsSessionToken: '',
		role: stringValue('role'),
		useSshTunnel: Object.keys(sshTunnel).length > 0,
		sshHost: stringValueFrom(sshTunnel, 'sshHost'),
		sshPort: stringValueFrom(sshTunnel, 'sshPort') || '22',
		sshUsername: stringValueFrom(sshTunnel, 'sshUsername'),
		sshPrivateKey: '',
		sshPrivateKeyPassphrase: '',
		sshHostKey: stringValueFrom(sshTunnel, 'sshHostKey'),
	};

	if (provider === 'motherduck') {
		values.accessToken = '';
	} else if (provider === 'snowflake') {
		values.authMode = (stringValue('authMode') || 'password') as WarehouseCredentialsFormValues['authMode'];
		values.user = stringValue('username');
	}
	return values;
}

function stringValueFrom(record: Record<string, unknown>, key: string): string {
	const value = record[key];
	return typeof value === 'string' || typeof value === 'number' ? String(value) : '';
}

function getErrorMessage(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function isSupportedSqlProvider(provider: string): provider is SqlProvider {
	return SQL_PROVIDERS.includes(provider as SqlProvider);
}
