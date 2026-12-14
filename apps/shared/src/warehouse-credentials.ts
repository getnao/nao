export type WarehouseCredentialInputType = 'boolean' | 'json' | 'number' | 'password' | 'select' | 'text' | 'textarea';

export type WarehouseAuthenticationMethod = 'password' | 'private_key' | 'token';

export interface WarehouseAuthenticationMethodDefinition {
	value: string;
	label: string;
	credentialFields: readonly string[];
	requiredFields: readonly string[];
}

export type WarehouseCredentialFormKey =
	| 'accessToken'
	| 'accountId'
	| 'authMode'
	| 'awsAccessKeyId'
	| 'awsRegion'
	| 'awsSecretAccessKey'
	| 'awsSessionToken'
	| 'catalog'
	| 'clientId'
	| 'clientSecret'
	| 'database'
	| 'datasetId'
	| 'driver'
	| 'gcpProjectId'
	| 'host'
	| 'httpPath'
	| 'httpScheme'
	| 'location'
	| 'password'
	| 'port'
	| 'privateKey'
	| 'privateKeyPassphrase'
	| 'protocol'
	| 'role'
	| 's3StagingDirectory'
	| 'schemaName'
	| 'secure'
	| 'serverHostname'
	| 'serviceAccountJson'
	| 'tenantId'
	| 'user'
	| 'warehouse'
	| 'workgroupName';

export interface WarehouseCredentialFieldDefinition {
	yamlKey: string;
	formKey?: WarehouseCredentialFormKey;
	label: string;
	placeholder?: string;
	input: WarehouseCredentialInputType;
	required: boolean | 'conditional';
	secret: boolean;
	authenticationMethod?: WarehouseAuthenticationMethod;
	onboarding?: 'custom' | 'hidden';
	options?: readonly string[];
}

export interface WarehouseProviderDefinition {
	label: string;
	defaultPort: number;
	defaultHttpScheme?: 'http' | 'https';
	schemaHint?: string;
	identifierField?: string;
	fields: readonly WarehouseCredentialFieldDefinition[];
}

export const WAREHOUSE_PROVIDER_CATALOG = {
	athena: {
		label: 'Amazon Athena',
		defaultPort: 443,
		identifierField: 'schema_name',
		fields: [
			{
				yamlKey: 'schema_name',
				formKey: 'database',
				label: 'Athena Database / Glue Schema',
				input: 'text',
				required: false,
				secret: false,
			},
			{
				yamlKey: 'region_name',
				formKey: 'awsRegion',
				label: 'AWS Region',
				input: 'text',
				required: true,
				secret: false,
				onboarding: 'custom',
			},
			{
				yamlKey: 's3_staging_dir',
				formKey: 's3StagingDirectory',
				label: 'S3 Staging Directory',
				input: 'text',
				required: true,
				secret: false,
				onboarding: 'custom',
			},
			{
				yamlKey: 'work_group',
				formKey: 'workgroupName',
				label: 'Workgroup Name',
				input: 'text',
				required: false,
				secret: false,
				onboarding: 'custom',
			},
			{
				yamlKey: 'aws_access_key_id',
				formKey: 'awsAccessKeyId',
				label: 'AWS Access Key ID',
				input: 'password',
				required: true,
				secret: true,
				onboarding: 'custom',
			},
			{
				yamlKey: 'aws_secret_access_key',
				formKey: 'awsSecretAccessKey',
				label: 'AWS Secret Access Key',
				input: 'password',
				required: true,
				secret: true,
				onboarding: 'custom',
			},
			{
				yamlKey: 'aws_session_token',
				formKey: 'awsSessionToken',
				label: 'AWS Session Token',
				input: 'password',
				required: false,
				secret: true,
				onboarding: 'custom',
			},
		],
	},
	bigquery: {
		label: 'BigQuery',
		defaultPort: 443,
		identifierField: 'project_id',
		fields: [
			{
				yamlKey: 'project_id',
				formKey: 'gcpProjectId',
				label: 'GCP Project ID',
				input: 'text',
				required: true,
				secret: false,
				onboarding: 'custom',
			},
			{
				yamlKey: 'dataset_id',
				formKey: 'datasetId',
				label: 'Dataset ID',
				input: 'text',
				required: false,
				secret: false,
				onboarding: 'custom',
			},
			{
				yamlKey: 'credentials_json',
				formKey: 'serviceAccountJson',
				label: 'Service Account JSON',
				input: 'json',
				required: true,
				secret: true,
				onboarding: 'custom',
			},
			{
				yamlKey: 'location',
				formKey: 'location',
				label: 'Location',
				input: 'text',
				required: false,
				secret: false,
				onboarding: 'custom',
			},
		],
	},
	clickhouse: {
		label: 'ClickHouse',
		defaultPort: 8123,
		fields: [
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			optionalTextField('database', 'database', 'Database Name'),
			requiredTextField('user', 'user', 'Username'),
			optionalSecretField('password', 'password', 'Password'),
			{
				yamlKey: 'protocol',
				formKey: 'protocol',
				label: 'Protocol',
				input: 'select',
				required: true,
				secret: false,
				onboarding: 'custom',
				options: ['http', 'native'],
			},
			{
				yamlKey: 'secure',
				formKey: 'secure',
				label: 'Use secure connection',
				input: 'boolean',
				required: false,
				secret: false,
				onboarding: 'custom',
			},
		],
	},
	databricks: {
		label: 'Databricks',
		defaultPort: 443,
		identifierField: 'catalog',
		fields: [
			requiredTextField('server_hostname', 'serverHostname', 'Server Hostname'),
			requiredTextField('http_path', 'httpPath', 'HTTP Path'),
			requiredSecretField('access_token', 'accessToken', 'Access Token'),
			optionalTextField('catalog', 'catalog', 'Catalog'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
		],
	},
	fabric: {
		label: 'Microsoft Fabric',
		defaultPort: 1433,
		fields: [
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			requiredTextField('database', 'database', 'Database Name'),
			customRequiredTextField('client_id', 'clientId', 'Client ID'),
			{
				...requiredSecretField('client_secret', 'clientSecret', 'Client Secret'),
				onboarding: 'custom',
			},
			{
				yamlKey: 'auth_mode',
				formKey: 'authMode',
				label: 'Authentication',
				input: 'select',
				required: true,
				secret: false,
				onboarding: 'hidden',
				options: ['azure_service_principal'],
			},
			customOptionalTextField('tenant_id', 'tenantId', 'Tenant ID'),
		],
	},
	motherduck: {
		label: 'MotherDuck',
		defaultPort: 443,
		fields: [
			requiredSecretField('token', 'accessToken', 'Access Token'),
			optionalTextField('database', 'database', 'Database Name'),
		],
	},
	mssql: {
		label: 'Microsoft SQL Server / Azure SQL',
		defaultPort: 1433,
		fields: [
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			requiredTextField('database', 'database', 'Database Name'),
			requiredTextField('user', 'user', 'Username'),
			requiredSecretField('password', 'password', 'Password'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
			optionalTextField('driver', 'driver', 'Driver'),
		],
	},
	mysql: {
		label: 'MySQL',
		defaultPort: 3306,
		schemaHint: '(optional)',
		fields: standardSqlFields(),
	},
	oracle: {
		label: 'Oracle',
		defaultPort: 1521,
		schemaHint: '(optional, defaults to username)',
		identifierField: 'service_name',
		fields: [
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			{
				...requiredTextField('service_name', 'database', 'Service Name'),
				placeholder: 'Enter your service name',
			},
			requiredTextField('user', 'user', 'Username'),
			requiredSecretField('password', 'password', 'Password'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
		],
	},
	postgres: {
		label: 'Postgres',
		defaultPort: 5432,
		schemaHint: '(optional, uses public by default)',
		fields: standardSqlFields(),
	},
	redshift: {
		label: 'Amazon Redshift',
		defaultPort: 5439,
		schemaHint: '(optional, uses public by default)',
		fields: [
			...standardSqlFields(),
			{
				yamlKey: 'auth_mode',
				formKey: 'authMode',
				label: 'Authentication',
				input: 'select',
				required: true,
				secret: false,
				onboarding: 'hidden',
				options: ['password'],
			},
			{
				yamlKey: 'sslmode',
				label: 'SSL Mode',
				input: 'select',
				required: true,
				secret: false,
				onboarding: 'hidden',
				options: ['require'],
			},
		],
	},
	snowflake: {
		label: 'Snowflake',
		defaultPort: 443,
		fields: [
			requiredTextField('database', 'database', 'Database Name'),
			requiredTextField('username', 'user', 'Username'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
			customOptionalTextField('warehouse', 'warehouse', 'Warehouse'),
			customRequiredTextField('account_id', 'accountId', 'Account Identifier'),
			optionalTextField('role', 'role', 'Role'),
			{
				...requiredSecretField('password', 'password', 'Password'),
				required: 'conditional',
				authenticationMethod: 'password',
				onboarding: 'custom',
			},
			{
				yamlKey: 'private_key',
				formKey: 'privateKey',
				label: 'Private Key',
				input: 'textarea',
				required: 'conditional',
				secret: true,
				authenticationMethod: 'private_key',
				onboarding: 'custom',
			},
			{
				...optionalSecretField('passphrase', 'privateKeyPassphrase', 'Private Key Passphrase'),
				authenticationMethod: 'private_key',
				onboarding: 'custom',
			},
			{
				...requiredSecretField('token', 'accessToken', 'Programmatic Access Token'),
				required: 'conditional',
				authenticationMethod: 'token',
				onboarding: 'custom',
			},
		],
	},
	starburst: {
		label: 'Starburst',
		defaultPort: 443,
		identifierField: 'catalog',
		fields: [
			requiredTextField('catalog', 'catalog', 'Catalog'),
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			requiredTextField('user', 'user', 'Username'),
			optionalSecretField('password', 'password', 'Password'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
		],
	},
	starrocks: {
		label: 'StarRocks',
		defaultPort: 9030,
		fields: [
			optionalTextField('catalog', 'catalog', 'Catalog'),
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			optionalTextField('database', 'database', 'Database Name'),
			requiredTextField('user', 'user', 'Username'),
			optionalSecretField('password', 'password', 'Password'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
		],
	},
	trino: {
		label: 'Trino',
		defaultPort: 8080,
		defaultHttpScheme: 'http',
		identifierField: 'catalog',
		fields: [
			requiredTextField('catalog', 'catalog', 'Catalog'),
			requiredTextField('host', 'host', 'Host'),
			requiredNumberField('port', 'port', 'Port'),
			{
				yamlKey: 'http_scheme',
				formKey: 'httpScheme',
				label: 'HTTP Scheme',
				input: 'select',
				required: true,
				secret: false,
				options: ['http', 'https'],
			},
			requiredTextField('user', 'user', 'Username'),
			optionalSecretField('password', 'password', 'Password'),
			optionalTextField('schema_name', 'schemaName', 'Default Schema'),
		],
	},
} as const satisfies Record<string, WarehouseProviderDefinition>;

export type WarehouseProvider = keyof typeof WAREHOUSE_PROVIDER_CATALOG;

export const SNOWFLAKE_AUTH_MODES = [
	{
		value: 'password',
		label: 'Password',
		credentialFields: ['password'],
		requiredFields: ['password'],
	},
	{
		value: 'private_key',
		label: 'Key pair',
		credentialFields: ['private_key', 'passphrase'],
		requiredFields: ['private_key'],
	},
	{
		value: 'programmatic_access_token',
		label: 'Programmatic access token',
		credentialFields: ['token'],
		requiredFields: ['token'],
	},
] as const satisfies readonly WarehouseAuthenticationMethodDefinition[];

export type SnowflakeAuthMode = (typeof SNOWFLAKE_AUTH_MODES)[number]['value'];

export const WAREHOUSE_AUTHENTICATION_METHODS = {
	snowflake: SNOWFLAKE_AUTH_MODES,
} as const satisfies Partial<Record<WarehouseProvider, readonly WarehouseAuthenticationMethodDefinition[]>>;

export const WAREHOUSE_SSH_TUNNEL_PROVIDERS: ReadonlySet<WarehouseProvider> = new Set([
	'mssql',
	'mysql',
	'postgres',
	'redshift',
]);

export type WarehouseSshTunnelFormKey =
	| 'sshHost'
	| 'sshPort'
	| 'sshUsername'
	| 'sshPrivateKey'
	| 'sshPrivateKeyPassphrase'
	| 'sshHostKey';

export interface WarehouseSshTunnelFieldDefinition {
	yamlKey: string;
	formKey: WarehouseSshTunnelFormKey;
	label: string;
	input: 'number' | 'password' | 'text' | 'textarea';
	required: boolean;
	secret: boolean;
	placeholder: string;
	hint?: string;
	fullWidth?: boolean;
	rows?: number;
}

export const WAREHOUSE_SSH_TUNNEL_FIELDS: readonly WarehouseSshTunnelFieldDefinition[] = [
	{
		yamlKey: 'ssh_host',
		formKey: 'sshHost',
		label: 'Bastion Host',
		input: 'text',
		required: true,
		secret: false,
		placeholder: 'bastion.example.com',
	},
	{
		yamlKey: 'ssh_port',
		formKey: 'sshPort',
		label: 'Bastion Port',
		input: 'number',
		required: true,
		secret: false,
		placeholder: '22',
	},
	{
		yamlKey: 'ssh_username',
		formKey: 'sshUsername',
		label: 'SSH Username',
		input: 'text',
		required: true,
		secret: false,
		placeholder: 'nao',
	},
	{
		yamlKey: 'ssh_private_key_passphrase',
		formKey: 'sshPrivateKeyPassphrase',
		label: 'Private Key Passphrase',
		input: 'password',
		required: false,
		secret: true,
		placeholder: 'Enter your key passphrase',
	},
	{
		yamlKey: 'ssh_private_key',
		formKey: 'sshPrivateKey',
		label: 'SSH Private Key',
		input: 'textarea',
		required: true,
		secret: true,
		placeholder: '-----BEGIN OPENSSH PRIVATE KEY-----\n…\n-----END OPENSSH PRIVATE KEY-----',
		fullWidth: true,
		rows: 6,
	},
	{
		yamlKey: 'ssh_host_key',
		formKey: 'sshHostKey',
		label: 'Bastion Host Key',
		input: 'text',
		required: true,
		secret: false,
		placeholder: 'bastion.example.com ssh-ed25519 AAAAC3NzaC1lZDI1NTE5AAAA…',
		hint: "The bastion's public SSH host key",
		fullWidth: true,
	},
];

export const WAREHOUSE_PROVIDERS = Object.keys(WAREHOUSE_PROVIDER_CATALOG) as [
	WarehouseProvider,
	...WarehouseProvider[],
];

const WAREHOUSE_DATA_SCOPE_FIELDS = new Set(['catalog', 'database', 'dataset_id', 'project_id', 'schema_name']);

export function getWarehouseIdentifierField(provider: WarehouseProvider): string {
	const definition: WarehouseProviderDefinition = WAREHOUSE_PROVIDER_CATALOG[provider];
	return definition.identifierField ?? 'database';
}

export const WAREHOUSE_PROVIDER_LABELS = Object.fromEntries(
	WAREHOUSE_PROVIDERS.map((provider) => [provider, WAREHOUSE_PROVIDER_CATALOG[provider].label]),
) as { [Provider in WarehouseProvider]: (typeof WAREHOUSE_PROVIDER_CATALOG)[Provider]['label'] };

export function isWarehouseProvider(provider: string): provider is WarehouseProvider {
	return Object.hasOwn(WAREHOUSE_PROVIDER_CATALOG, provider);
}

export function getWarehouseCredentialField(
	provider: WarehouseProvider,
	yamlKey: string,
): WarehouseCredentialFieldDefinition | undefined {
	const definition: WarehouseProviderDefinition = WAREHOUSE_PROVIDER_CATALOG[provider];
	return definition.fields.find((field) => field.yamlKey === yamlKey);
}

export function isWarehouseDataScopeField(provider: WarehouseProvider, yamlKey: string): boolean {
	return WAREHOUSE_DATA_SCOPE_FIELDS.has(yamlKey) && getWarehouseCredentialField(provider, yamlKey) !== undefined;
}

export function getWarehouseCredentialLabel(provider: WarehouseProvider, fieldPath: string): string {
	for (const yamlKey of fieldPath.split('.')) {
		const field = getWarehouseCredentialField(provider, yamlKey);
		if (field) {
			return field.label;
		}
	}
	return fieldPath.split('.').at(-1)?.replaceAll('_', ' ') ?? fieldPath;
}

export function isSnowflakeAuthenticationFieldRequired(method: string, yamlKey: string): boolean {
	return (
		SNOWFLAKE_AUTH_MODES.find((candidate) => candidate.value === method)?.requiredFields.some(
			(requiredField) => requiredField === yamlKey,
		) ?? false
	);
}

function standardSqlFields(): readonly WarehouseCredentialFieldDefinition[] {
	return [
		requiredTextField('host', 'host', 'Host'),
		requiredNumberField('port', 'port', 'Port'),
		requiredTextField('database', 'database', 'Database Name'),
		requiredTextField('user', 'user', 'Username'),
		requiredSecretField('password', 'password', 'Password'),
		optionalTextField('schema_name', 'schemaName', 'Default Schema'),
	];
}

function requiredTextField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { yamlKey, formKey, label, input: 'text', required: true, secret: false };
}

function optionalTextField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { yamlKey, formKey, label, input: 'text', required: false, secret: false };
}

function requiredNumberField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { yamlKey, formKey, label, input: 'number', required: true, secret: false };
}

function requiredSecretField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { yamlKey, formKey, label, input: 'password', required: true, secret: true };
}

function optionalSecretField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { yamlKey, formKey, label, input: 'password', required: false, secret: true };
}

function customRequiredTextField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { ...requiredTextField(yamlKey, formKey, label), onboarding: 'custom' };
}

function customOptionalTextField(
	yamlKey: string,
	formKey: WarehouseCredentialFormKey,
	label: string,
): WarehouseCredentialFieldDefinition {
	return { ...optionalTextField(yamlKey, formKey, label), onboarding: 'custom' };
}
