import { useForm } from '@tanstack/react-form';
import { useEffect } from 'react';
import {
	isSnowflakeAuthenticationFieldRequired,
	SNOWFLAKE_AUTH_MODES,
	WAREHOUSE_SSH_TUNNEL_FIELDS,
	WAREHOUSE_SSH_TUNNEL_PROVIDERS,
} from '@nao/shared/warehouse-credentials';

import {
	getClickHouseDefaultPort,
	getTrinoDefaultPort,
	getWarehouseCredentialsDefaults,
} from './warehouse-credentials';
import { getDatabaseFieldDefinition, providerHasField, SQL_PROVIDER_SETTINGS } from './warehouse-provider-config';
import type { WarehouseCredentialsFormValues } from './warehouse-credentials';
import type { SqlProvider, WarehouseCredentialField } from './warehouse-provider-config';
import type { ComponentProps } from 'react';

import { Button } from '@/components/ui/button';
import { Callout } from '@/components/ui/callout';
import { Checkbox } from '@/components/ui/checkbox';
import {
	PasswordField as BasePasswordField,
	TextareaField as BaseTextareaField,
	TextField as BaseTextField,
} from '@/components/ui/form-fields';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Switch } from '@/components/ui/switch';

interface WarehouseCredentialsFormProps {
	provider: SqlProvider;
	onSubmit?: (values: WarehouseCredentialsFormValues) => Promise<void>;
	onSubmitAction?: () => Promise<void>;
	onCancel?: () => void;
	isValidating: boolean;
	isPending: boolean;
	error: { message: string } | null;
	initialValues?: WarehouseCredentialsFormValues;
	onValuesChange?: (values: WarehouseCredentialsFormValues) => void;
	submitHint?: string;
	submitLabel?: string;
	pendingLabel?: string;
	isDisabled?: boolean;
	submitDisabled?: boolean;
}

export function WarehouseCredentialsForm({
	provider,
	onSubmit,
	onSubmitAction,
	onCancel,
	isValidating,
	isPending,
	error,
	initialValues,
	onValuesChange,
	submitHint,
	submitLabel = 'Connect',
	pendingLabel = 'Starting setup…',
	isDisabled = false,
	submitDisabled,
}: WarehouseCredentialsFormProps) {
	const settings = SQL_PROVIDER_SETTINGS[provider];
	const hasField = (field: WarehouseCredentialField) => providerHasField(provider, field);
	const databaseField = getDatabaseFieldDefinition(provider);
	const form = useForm({
		defaultValues: initialValues ?? getWarehouseCredentialsDefaults(provider),
		onSubmit: async ({ value }) => {
			await onSubmit?.(value);
		},
	});
	const replaceDefaultPort = (currentDefault: number, nextDefault: number) => {
		if (form.getFieldValue('port') === String(currentDefault)) {
			form.setFieldValue('port', String(nextDefault));
		}
	};

	return (
		<form
			onSubmit={(event) => {
				event.preventDefault();
				if (onSubmit) {
					form.handleSubmit();
				}
			}}
			className='flex flex-col gap-4'
		>
			<form.Subscribe selector={(state) => state.values}>
				{(values) => <FormValuesObserver values={values} onChange={onValuesChange} />}
			</form.Subscribe>
			<fieldset disabled={isDisabled || isValidating || isPending}>
				<div className='grid gap-4 sm:grid-cols-2 [&>*]:min-w-0'>
					{provider === 'bigquery' && (
						<>
							<TextField
								form={form}
								name='gcpProjectId'
								label='GCP Project ID'
								placeholder='Enter your GCP project ID'
								required={true}
							/>
							<TextField
								form={form}
								name='datasetId'
								label='Dataset ID'
								hint='(optional)'
								placeholder='Enter your dataset ID'
								required={false}
							/>
							<div className='sm:col-span-2 [&_textarea]:max-h-40 [&_textarea]:field-sizing-fixed [&_textarea]:overflow-y-auto [&_textarea]:font-sans [&_textarea]:text-sm'>
								<TextareaField
									form={form}
									name='serviceAccountJson'
									label='Service Account JSON'
									placeholder='Enter your service account JSON'
									required={true}
									rows={6}
								/>
							</div>
							<TextField
								form={form}
								name='location'
								label='Location'
								hint='(optional)'
								placeholder='Enter your location'
								required={false}
							/>
						</>
					)}
					{hasField('serverHostname') && (
						<TextField
							form={form}
							name='serverHostname'
							label='Server Hostname'
							placeholder='Enter your server hostname'
							required={true}
						/>
					)}
					{hasField('httpPath') && (
						<TextField
							form={form}
							name='httpPath'
							label='HTTP Path'
							placeholder='Enter your HTTP path'
							required={true}
						/>
					)}
					{hasField('accessToken') && (
						<PasswordField
							form={form}
							name='accessToken'
							label='Access Token'
							placeholder='Enter your access token'
							required={true}
						/>
					)}
					{hasField('catalog') && (
						<TextField
							form={form}
							name='catalog'
							label='Catalog'
							placeholder='Enter your catalog'
							required={provider === 'trino' || provider === 'starburst'}
						/>
					)}
					{hasField('host') && (
						<TextField form={form} name='host' label='Host' placeholder='localhost' required={true} />
					)}
					{hasField('port') && (
						<TextField
							form={form}
							name='port'
							label='Port'
							type='number'
							placeholder={String(settings.defaultPort)}
							required={true}
						/>
					)}
					{hasField('httpScheme') && (
						<form.Field name='httpScheme'>
							{(field) => (
								<div className='grid gap-2'>
									<label htmlFor='warehouse-http-scheme' className='text-sm font-medium'>
										HTTP Scheme
									</label>
									<Select
										value={field.state.value}
										onValueChange={(value) => {
											const nextScheme = value as 'http' | 'https';
											replaceDefaultPort(
												getTrinoDefaultPort(field.state.value),
												getTrinoDefaultPort(nextScheme),
											);
											field.handleChange(nextScheme);
										}}
									>
										<SelectTrigger id='warehouse-http-scheme'>
											<SelectValue />
										</SelectTrigger>
										<SelectContent>
											<SelectItem value='http'>HTTP</SelectItem>
											<SelectItem value='https'>HTTPS</SelectItem>
										</SelectContent>
									</Select>
								</div>
							)}
						</form.Field>
					)}
					{hasField('database') && (
						<TextField
							form={form}
							name='database'
							label={databaseField?.label ?? 'Database Name'}
							placeholder={databaseField?.placeholder ?? 'Enter your database name'}
							required={provider !== 'athena' && provider !== 'motherduck' && provider !== 'starrocks'}
						/>
					)}
					{hasField('user') && (
						<TextField
							form={form}
							name='user'
							label='Username'
							placeholder='Enter your username'
							required={true}
						/>
					)}
					{hasField('password') && (
						<PasswordField
							form={form}
							name='password'
							label='Password'
							placeholder='Enter your password'
							required={
								provider !== 'clickhouse' &&
								provider !== 'starrocks' &&
								provider !== 'trino' &&
								provider !== 'starburst'
							}
						/>
					)}
					{provider === 'snowflake' && (
						<>
							<form.Field name='authMode'>
								{(field) => (
									<div className='grid gap-2'>
										<label htmlFor='warehouse-auth-mode' className='text-sm font-medium'>
											Authentication
										</label>
										<Select value={field.state.value} onValueChange={field.handleChange}>
											<SelectTrigger id='warehouse-auth-mode' className='w-full'>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												{SNOWFLAKE_AUTH_MODES.map((mode) => (
													<SelectItem key={mode.value} value={mode.value}>
														{mode.label}
													</SelectItem>
												))}
											</SelectContent>
										</Select>
									</div>
								)}
							</form.Field>
							<form.Subscribe selector={(state) => state.values.authMode}>
								{(authMode) => (
									<>
										{authMode === 'password' && (
											<PasswordField
												form={form}
												name='password'
												label='Password'
												placeholder='Enter your password'
												required={isSnowflakeAuthenticationFieldRequired(authMode, 'password')}
											/>
										)}
										{authMode === 'private_key' && (
											<>
												<PasswordField
													form={form}
													name='privateKeyPassphrase'
													label='Private Key Passphrase'
													hint='(optional)'
													placeholder='Enter your key passphrase'
												/>
												<div className='sm:col-span-2 [&_textarea]:max-h-40 [&_textarea]:field-sizing-fixed [&_textarea]:overflow-y-auto'>
													<TextareaField
														form={form}
														name='privateKey'
														label='Private Key'
														placeholder={
															'-----BEGIN PRIVATE KEY-----\n…\n-----END PRIVATE KEY-----'
														}
														required={isSnowflakeAuthenticationFieldRequired(
															authMode,
															'private_key',
														)}
														rows={6}
													/>
												</div>
											</>
										)}
										{authMode === 'programmatic_access_token' && (
											<PasswordField
												form={form}
												name='accessToken'
												label='Programmatic Access Token'
												placeholder='Enter your access token'
												required={isSnowflakeAuthenticationFieldRequired(authMode, 'token')}
											/>
										)}
									</>
								)}
							</form.Subscribe>
						</>
					)}
					{hasField('role') && (
						<TextField
							form={form}
							name='role'
							label='Role'
							hint='(optional, uses default role)'
							placeholder='Enter your Snowflake role'
							required={false}
						/>
					)}
					{hasField('schemaName') && (
						<TextField
							form={form}
							name='schemaName'
							label='Default Schema'
							hint={settings.schemaHint}
							placeholder='public'
						/>
					)}
					{WAREHOUSE_SSH_TUNNEL_PROVIDERS.has(provider) && (
						<>
							<form.Field name='useSshTunnel'>
								{(field) => (
									<div className='flex items-center gap-2 sm:col-span-2'>
										<Switch
											id='warehouse-use-ssh-tunnel'
											checked={field.state.value}
											onCheckedChange={field.handleChange}
										/>
										<label htmlFor='warehouse-use-ssh-tunnel' className='text-sm font-medium'>
											Connect through an SSH bastion
										</label>
									</div>
								)}
							</form.Field>
							<form.Subscribe selector={(state) => state.values.useSshTunnel}>
								{(enabled) =>
									enabled && (
										<>
											{WAREHOUSE_SSH_TUNNEL_FIELDS.map((field) => {
												if (field.input === 'textarea') {
													return (
														<div
															key={field.formKey}
															className='sm:col-span-2 [&_textarea]:max-h-40 [&_textarea]:field-sizing-fixed [&_textarea]:overflow-y-auto'
														>
															<TextareaField
																form={form}
																name={field.formKey}
																label={field.label}
																placeholder={field.placeholder}
																required={field.required}
																rows={field.rows}
															/>
														</div>
													);
												}
												const input =
													field.input === 'password' ? (
														<PasswordField
															form={form}
															name={field.formKey}
															label={field.label}
															hint={field.required ? undefined : '(optional)'}
															placeholder={field.placeholder}
															required={field.required}
														/>
													) : (
														<TextField
															form={form}
															name={field.formKey}
															label={field.label}
															hint={field.hint}
															type={field.input === 'number' ? 'number' : undefined}
															placeholder={field.placeholder}
															required={field.required}
														/>
													);
												return field.fullWidth ? (
													<div key={field.formKey} className='sm:col-span-2'>
														{input}
													</div>
												) : (
													<div key={field.formKey}>{input}</div>
												);
											})}
										</>
									)
								}
							</form.Subscribe>
						</>
					)}
					{provider === 'clickhouse' && (
						<>
							<form.Field name='protocol'>
								{(field) => (
									<div className='grid gap-2'>
										<label htmlFor='warehouse-protocol' className='text-sm font-medium'>
											Protocol
										</label>
										<Select
											value={field.state.value}
											onValueChange={(value) => {
												const nextProtocol = value as 'http' | 'native';
												const secure = form.getFieldValue('secure');
												replaceDefaultPort(
													getClickHouseDefaultPort(field.state.value, secure),
													getClickHouseDefaultPort(nextProtocol, secure),
												);
												field.handleChange(nextProtocol);
											}}
										>
											<SelectTrigger id='warehouse-protocol'>
												<SelectValue />
											</SelectTrigger>
											<SelectContent>
												<SelectItem value='http'>HTTP</SelectItem>
												<SelectItem value='native'>Native TCP</SelectItem>
											</SelectContent>
										</Select>
									</div>
								)}
							</form.Field>
							<form.Field name='secure'>
								{(field) => (
									<label className='flex items-center gap-2 text-sm font-medium'>
										<Checkbox
											checked={field.state.value}
											onCheckedChange={(checked) => {
												const nextSecure = checked === true;
												const protocol = form.getFieldValue('protocol');
												replaceDefaultPort(
													getClickHouseDefaultPort(protocol, field.state.value),
													getClickHouseDefaultPort(protocol, nextSecure),
												);
												field.handleChange(nextSecure);
											}}
										/>
										Use secure connection
									</label>
								)}
							</form.Field>
						</>
					)}
					{provider === 'snowflake' && (
						<>
							<TextField
								form={form}
								name='warehouse'
								label='Warehouse'
								placeholder='Enter your warehouse name'
								required={false}
							/>
							<TextField
								form={form}
								name='accountId'
								label='Account Identifier'
								placeholder='Enter your account ID'
								required={true}
							/>
						</>
					)}
					{provider === 'fabric' && (
						<>
							<TextField
								form={form}
								name='clientId'
								label='Client ID'
								placeholder='Enter your client ID'
								required={true}
							/>
							<PasswordField
								form={form}
								name='clientSecret'
								label='Client Secret'
								placeholder='Enter your client secret'
								required={true}
							/>
							<TextField
								form={form}
								name='tenantId'
								label='Tenant ID'
								placeholder='Enter your tenant ID'
								required={false}
							/>
						</>
					)}
					{hasField('driver') && (
						<TextField
							form={form}
							name='driver'
							label='Driver'
							placeholder='Enter your driver'
							required={false}
						/>
					)}
					{provider === 'athena' && (
						<>
							<TextField
								form={form}
								name='awsRegion'
								label='AWS Region'
								placeholder='Enter your AWS region'
								required={true}
							/>
							<TextField
								form={form}
								name='s3StagingDirectory'
								label='S3 Staging Directory'
								placeholder='Enter your S3 staging directory'
								required={true}
							/>
							<TextField
								form={form}
								name='workgroupName'
								label='Workgroup Name'
								placeholder='Enter your workgroup name'
								required={false}
							/>
							<TextField
								form={form}
								name='awsAccessKeyId'
								label='AWS Access Key ID'
								placeholder='Enter your AWS access key ID'
								required={true}
							/>
							<PasswordField
								form={form}
								name='awsSecretAccessKey'
								label='AWS Secret Access Key'
								placeholder='Enter your AWS secret access key'
								required={true}
							/>
							<PasswordField
								form={form}
								name='awsSessionToken'
								label='AWS Session Token'
								placeholder='Enter your AWS session token'
								required={false}
							/>
						</>
					)}
				</div>
			</fieldset>
			{error && (
				<Callout
					variant='destructive'
					role='alert'
					className='items-center rounded-lg border-destructive/15 bg-destructive/5 px-3 py-2.5 text-xs [&>svg]:mt-0'
				>
					{error.message}
				</Callout>
			)}
			{(onSubmit || onSubmitAction) && (
				<form.Subscribe selector={(state) => state.canSubmit}>
					{(canSubmit) => (
						<div className='flex items-center gap-3'>
							{submitHint && <p className='text-xs text-muted-foreground'>{submitHint}</p>}
							<div className='ml-auto flex gap-2'>
								{onCancel && (
									<Button
										variant='ghost'
										size='sm'
										type='button'
										className='rounded-full'
										onClick={onCancel}
									>
										Cancel
									</Button>
								)}
								<Button
									size='sm'
									type={onSubmitAction ? 'button' : 'submit'}
									className='rounded-full'
									disabled={(submitDisabled ?? !canSubmit) || isValidating || isPending}
									isLoading={isValidating || isPending}
									onClick={
										onSubmitAction ? () => void onSubmitAction().catch(() => undefined) : undefined
									}
								>
									{isValidating ? 'Checking connection…' : isPending ? pendingLabel : submitLabel}
								</Button>
							</div>
						</div>
					)}
				</form.Subscribe>
			)}
		</form>
	);
}

function FormValuesObserver({
	values,
	onChange,
}: {
	values: WarehouseCredentialsFormValues;
	onChange?: (values: WarehouseCredentialsFormValues) => void;
}) {
	useEffect(() => {
		onChange?.(values);
	}, [onChange, values]);
	return null;
}

function TextField(props: ComponentProps<typeof BaseTextField>) {
	return <BaseTextField {...props} errorPlacement='label' />;
}

function PasswordField(props: ComponentProps<typeof BasePasswordField>) {
	return <BasePasswordField {...props} errorPlacement='label' />;
}

function TextareaField(props: ComponentProps<typeof BaseTextareaField>) {
	return <BaseTextareaField {...props} errorPlacement='label' />;
}
