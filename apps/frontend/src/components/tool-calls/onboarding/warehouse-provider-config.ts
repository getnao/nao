import { requestWarehouseCredentials } from '@nao/shared/tools';

export type SqlProvider = requestWarehouseCredentials.Provider;

export type WarehouseCredentialField =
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
	| 'protocol'
	| 's3StagingDirectory'
	| 'schemaName'
	| 'secure'
	| 'serverHostname'
	| 'serviceAccountJson'
	| 'tenantId'
	| 'user'
	| 'warehouse'
	| 'workgroupName';

interface SqlProviderSettings {
	label: string;
	defaultPort: number;
	schemaHint?: string;
	databaseLabel?: string;
	databasePlaceholder?: string;
	defaultHttpScheme?: 'http' | 'https';
	fields: readonly WarehouseCredentialField[];
}

export const WAREHOUSE_PROVIDER_LABELS = requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS;

export const SQL_PROVIDER_SETTINGS: Record<SqlProvider, SqlProviderSettings> = {
	athena: {
		label: 'Amazon Athena',
		defaultPort: 443,
		databaseLabel: 'Athena Database / Glue Schema',
		fields: [
			'database',
			'awsRegion',
			's3StagingDirectory',
			'workgroupName',
			'awsAccessKeyId',
			'awsSecretAccessKey',
			'awsSessionToken',
		],
	},
	bigquery: {
		label: 'BigQuery',
		defaultPort: 443,
		fields: ['gcpProjectId', 'datasetId', 'serviceAccountJson', 'location'],
	},
	clickhouse: {
		label: 'ClickHouse',
		defaultPort: 8123,
		fields: ['host', 'port', 'database', 'user', 'password', 'protocol', 'secure'],
	},
	databricks: {
		label: 'Databricks',
		defaultPort: 443,
		fields: ['serverHostname', 'httpPath', 'accessToken', 'catalog', 'schemaName'],
	},
	fabric: {
		label: 'Fabric',
		defaultPort: 1433,
		fields: ['host', 'port', 'database', 'clientId', 'clientSecret', 'tenantId'],
	},
	motherduck: {
		label: 'MotherDuck',
		defaultPort: 443,
		fields: ['accessToken', 'database'],
	},
	mssql: {
		label: 'Microsoft SQL Server',
		defaultPort: 1433,
		fields: ['host', 'port', 'database', 'user', 'password', 'schemaName', 'driver'],
	},
	mysql: {
		label: 'MySQL',
		defaultPort: 3306,
		schemaHint: '(optional)',
		fields: ['host', 'port', 'database', 'user', 'password', 'schemaName'],
	},
	oracle: {
		label: 'Oracle',
		defaultPort: 1521,
		schemaHint: '(optional, defaults to username)',
		databaseLabel: 'Service Name',
		databasePlaceholder: 'Enter your service name',
		fields: ['host', 'port', 'database', 'user', 'password', 'schemaName'],
	},
	postgres: {
		label: 'Postgres',
		defaultPort: 5432,
		schemaHint: '(optional, uses public by default)',
		fields: ['host', 'port', 'database', 'user', 'password', 'schemaName'],
	},
	redshift: {
		label: 'Amazon Redshift',
		defaultPort: 5439,
		schemaHint: '(optional, uses public by default)',
		fields: ['host', 'port', 'database', 'user', 'password', 'schemaName'],
	},
	snowflake: {
		label: 'Snowflake',
		defaultPort: 443,
		fields: ['database', 'user', 'schemaName', 'warehouse', 'accountId'],
	},
	starrocks: {
		label: 'StarRocks',
		defaultPort: 9030,
		fields: ['catalog', 'host', 'port', 'database', 'user', 'password', 'schemaName'],
	},
	trino: {
		label: 'Trino',
		defaultPort: 8080,
		defaultHttpScheme: 'http',
		fields: ['catalog', 'host', 'port', 'httpScheme', 'user', 'password', 'schemaName'],
	},
};

export function isSqlProvider(provider: requestWarehouseCredentials.Provider): provider is SqlProvider {
	return Object.prototype.hasOwnProperty.call(SQL_PROVIDER_SETTINGS, provider);
}

export function providerHasField(provider: SqlProvider, field: WarehouseCredentialField): boolean {
	return SQL_PROVIDER_SETTINGS[provider].fields.includes(field);
}
