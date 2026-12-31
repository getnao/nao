import crypto from 'node:crypto';
import path from 'node:path';

import { normalizeReadableSource } from '@nao/shared/readable-source';
import { isLlmProvider, LLM_PROVIDERS, NAMED_PROVIDER_KIND } from '@nao/shared/types';
import dotenv from 'dotenv';
import { z } from 'zod/v4';

import {
	parseEntraGroupNaoGroupMapping,
	parseEntraGroupOrganizationRoleMapping,
	parseOidcGroupNaoGroupMapping,
} from './utils/sso-group-mapping';

// Loads .env file at the root of the repository
dotenv.config({
	path: path.join(process.cwd(), '..', '..', '.env'),
});

const optionalNonEmptyString = z
	.string()
	.optional()
	.transform((value) => value?.trim() || undefined);

const projectHostApprovals = z
	.string()
	.optional()
	.transform((value, context): Record<string, string[]> => {
		if (!value?.trim()) {
			return {};
		}
		try {
			const parsed: unknown = JSON.parse(value);
			if (
				typeof parsed !== 'object' ||
				parsed === null ||
				Array.isArray(parsed) ||
				Object.values(parsed).some(
					(hosts) =>
						!Array.isArray(hosts) ||
						hosts.length === 0 ||
						hosts.some((host) => typeof host !== 'string' || !host.trim()),
				)
			) {
				throw new Error();
			}
			return parsed as Record<string, string[]>;
		} catch {
			context.addIssue({
				code: 'custom',
				message: 'must be a JSON object mapping project IDs to non-empty hostname arrays',
			});
			return z.NEVER;
		}
	});

function parseCommaSeparatedList(value: string | undefined): string[] {
	return (value ?? '')
		.split(',')
		.map((entry) => entry.trim())
		.filter(Boolean);
}

function parseReadableBuckets(value: string | undefined, ctx: z.RefinementCtx): string[] {
	return parseCommaSeparatedList(value).map((entry) => {
		const bucket = /^(gs|s3):\/\//i.test(entry) ? normalizeReadableSource(entry) : null;
		if (!bucket) {
			ctx.addIssue({
				code: 'custom',
				message: `NAO_READABLE_BUCKETS entries must be gs://bucket or s3://bucket prefixes, got "${entry}"`,
			});
		}
		return bucket ?? entry;
	});
}

function blankToUndefined(value: unknown): unknown {
	return typeof value === 'string' && value.trim() === '' ? undefined : value;
}

const stripeIdentifier = z.string().trim().min(1);

const stripeConfigSchema = z.object({
	products: z.object({
		legacyUnlimited: stripeIdentifier,
		trial: stripeIdentifier,
		team: stripeIdentifier,
		unlimited: stripeIdentifier,
		credit: stripeIdentifier,
		platformFee: stripeIdentifier,
	}),
	prices: z.object({
		trial: stripeIdentifier,
		cloud_team_monthly_v1: stripeIdentifier,
		cloud_team_yearly_v1: stripeIdentifier,
		cloud_unlimited_monthly_v1: stripeIdentifier,
		cloud_unlimited_yearly_v1: stripeIdentifier,
	}),
	portalConfigurationId: stripeIdentifier.optional(),
});

export type StripeConfig = z.output<typeof stripeConfigSchema>;

const emittedDeprecationWarnings = new Set<string>();

function resolveOidcGroupNaoRoleMapping(
	canonicalMapping: string | undefined,
	deprecatedMapping: string | undefined,
): string | undefined {
	return resolveDeprecatedEnvAlias(
		canonicalMapping,
		deprecatedMapping,
		'OIDC_GROUP_NAO_ROLE_MAPPING',
		'OIDC_GROUP_ROLE_MAPPING',
	);
}

function resolveAzureAdGroupNaoRoleMapping(
	canonicalMapping: string | undefined,
	deprecatedMapping: string | undefined,
): string | undefined {
	return resolveDeprecatedEnvAlias(
		canonicalMapping,
		deprecatedMapping,
		'AZURE_AD_GROUP_NAO_ROLE_MAPPING',
		'AZURE_AD_GROUP_ROLE_MAPPING',
	);
}

function resolveDeprecatedEnvAlias(
	canonicalValue: string | undefined,
	deprecatedValue: string | undefined,
	canonicalName: string,
	deprecatedName: string,
): string | undefined {
	if (deprecatedValue !== undefined && !emittedDeprecationWarnings.has(deprecatedName)) {
		const ignoredSuffix =
			canonicalValue !== undefined ? ` ${deprecatedName} is ignored because ${canonicalName} is set.` : '';
		console.warn(
			`${deprecatedName} is deprecated; use ${canonicalName} instead. Support for the old name will be removed in a future release.${ignoredSuffix}`,
		);
		emittedDeprecationWarnings.add(deprecatedName);
	}

	return canonicalValue ?? deprecatedValue;
}

function resolveDeprecatedEnvAliases(value: unknown): unknown {
	if (!value || typeof value !== 'object' || Array.isArray(value)) {
		return value;
	}

	const resolved = { ...(value as Record<string, unknown>) };
	setResolvedEnvValue(
		resolved,
		'AZURE_AD_GROUP_NAO_ROLE_MAPPING',
		resolveAzureAdGroupNaoRoleMapping(
			resolved.AZURE_AD_GROUP_NAO_ROLE_MAPPING as string | undefined,
			resolved.AZURE_AD_GROUP_ROLE_MAPPING as string | undefined,
		),
	);
	setResolvedEnvValue(
		resolved,
		'OIDC_GROUP_NAO_ROLE_MAPPING',
		resolveOidcGroupNaoRoleMapping(
			resolved.OIDC_GROUP_NAO_ROLE_MAPPING as string | undefined,
			resolved.OIDC_GROUP_ROLE_MAPPING as string | undefined,
		),
	);
	for (const flag of ['AUTOMATIONS_ENABLED', 'CONTEXT_RECOMMENDATIONS_ENABLED', 'CUSTOM_STORIES_ENABLED']) {
		setResolvedEnvValue(
			resolved,
			flag,
			resolveDeprecatedEnvAlias(
				resolved[flag] as string | undefined,
				resolved[`BETA_${flag}`] as string | undefined,
				flag,
				`BETA_${flag}`,
			),
		);
	}
	return resolved;
}

function setResolvedEnvValue(resolved: Record<string, unknown>, name: string, value: string | undefined): void {
	if (value === undefined) {
		delete resolved[name];
		return;
	}
	resolved[name] = value;
}

const encryptionKeySchema = z
	.string()
	.optional()
	.transform((val) => val?.trim() || undefined)
	.pipe(z.string().min(32, { message: 'must be at least 32 characters long' }).optional());

const kmsCredentialsSchema = z.object({ client_email: z.string().min(1), private_key: z.string().min(1) });

const baseRawEnvSchema = z.object({
	MODE: z.enum(['dev', 'prod', 'test']).default('dev'),

	DB_URI: z.string().default('sqlite:./db.sqlite'),
	/** Dev preview: serve the Wrapped deck from this JSON file instead of computing it from the database. */
	WRAPPED_SNAPSHOT_PATH: z.string().optional(),
	DB_SSL: z
		.enum(['true', 'false'])
		.optional()
		.transform((val) => val === 'true'),
	DB_QUERY_LOGGING: z
		.enum(['true', 'false'])
		.optional()
		.transform((val) => val === 'true'),

	BETTER_AUTH_URL: z.url({ message: 'BETTER_AUTH_URL must be a valid URL' }).default('http://localhost:5005/'),
	BETTER_AUTH_SECRET: z.string().min(20).default(crypto.randomBytes(32).toString('hex')),

	/** Master key that encrypts the secrets stored in the database. Losing it makes them unreadable. */
	NAO_ENCRYPTION_KEY: encryptionKeySchema,
	/** The key NAO_ENCRYPTION_KEY replaces, kept until every secret is encrypted with the new one. */
	NAO_ENCRYPTION_PREVIOUS_KEY: encryptionKeySchema,
	/** Google Cloud KMS key ring used instead: each owner gets its own key there, and no key ever reaches this server. */
	NAO_ENCRYPTION_KMS_KEY_RING: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(
			z
				.string()
				.regex(/^projects\/[\w.:-]+\/locations\/[\w-]+\/keyRings\/[\w-]+$/, {
					message: 'NAO_ENCRYPTION_KMS_KEY_RING must look like projects/…/locations/…/keyRings/…',
				})
				.optional(),
		),
	/** JSON key of the service account that may create and use keys in that key ring. Unset, the default Google credentials are used. */
	NAO_ENCRYPTION_KMS_CREDENTIALS: z
		.string()
		.optional()
		.transform((val, ctx) => {
			if (!val?.trim()) {
				return undefined;
			}
			try {
				return kmsCredentialsSchema.parse(JSON.parse(val));
			} catch {
				ctx.addIssue({
					code: 'custom',
					message: 'NAO_ENCRYPTION_KMS_CREDENTIALS must be the JSON key of a Google service account',
				});
				return z.NEVER;
			}
		}),
	REDIS_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),

	GOOGLE_CLIENT_ID: z.string().optional(),
	GOOGLE_CLIENT_SECRET: z.string().optional(),
	GOOGLE_AUTH_DOMAINS: z.string().optional(),

	GITHUB_CLIENT_ID: z.string().optional(),
	GITHUB_CLIENT_SECRET: z.string().optional(),
	GITHUB_ALLOWED_USERS: z.string().optional(),
	/**
	 * GitHub access token every project commits, pushes and opens pull requests with, as when an admin saves one in
	 * Settings > Git. It takes over from a saved token, and nao Cloud ignores it, as each project saves its own.
	 */
	GITHUB_ACCESS_TOKEN: optionalNonEmptyString,
	GITHUB_SSO: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),
	GITHUB_BASE_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'GITHUB_BASE_URL must be a valid URL' }).optional()),
	GITHUB_API_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'GITHUB_API_URL must be a valid URL' }).optional()),

	GITLAB_CLIENT_ID: z.string().optional(),
	GITLAB_CLIENT_SECRET: z.string().optional(),
	GITLAB_ALLOWED_USERS: z.string().optional(),
	GITLAB_SSO: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),
	GITLAB_BASE_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'GITLAB_BASE_URL must be a valid URL' }).optional()),
	GITLAB_REDIRECT_URI: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'GITLAB_REDIRECT_URI must be a valid URL' }).optional()),

	CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((value) => value === 'true'),

	CLOUD_GITHUB_PROJECT_ORG: optionalNonEmptyString,
	CLOUD_GITHUB_PROJECT_APP_ID: optionalNonEmptyString,
	CLOUD_GITHUB_PROJECT_INSTALLATION_ID: optionalNonEmptyString,
	CLOUD_GITHUB_PROJECT_PRIVATE_KEY: optionalNonEmptyString,

	AZURE_AD_CLIENT_ID: z.string().optional(),
	AZURE_AD_CLIENT_SECRET: z.string().optional(),
	AZURE_AD_TENANT_ID: z.string().optional(),
	AZURE_AD_TOKEN_SCOPE: z.string().optional(),
	AZURE_AD_GROUP_NAO_GROUP_MAPPING: z
		.string()
		.optional()
		.refine((value) => parseEntraGroupNaoGroupMapping(value).status === 'valid', {
			message:
				'AZURE_AD_GROUP_NAO_GROUP_MAPPING must use Entra-group-object-id:project-scope:nao-user-group entries',
		}),
	AZURE_AD_GROUP_NAO_ROLE_MAPPING: z
		.string()
		.optional()
		.refine((value) => parseEntraGroupOrganizationRoleMapping(value).status === 'valid', {
			message: 'AZURE_AD_GROUP_NAO_ROLE_MAPPING must use Entra-group-object-id:organization-role entries',
		}),
	AZURE_AD_GROUP_ROLE_MAPPING: z.string().optional(),

	ENABLE_USER_LOGIN: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),
	ENABLE_USER_SIGNUP: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),
	ENABLE_CONVERSATION_FEEDBACK_PROMPT: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	DEFAULT_USER_ROLE: z.enum(['admin', 'user', 'viewer']).default('user'),

	OIDC_PROVIDER_ID: z.string().optional(),
	OIDC_PROVIDER_NAME: z.string().optional(),
	OIDC_DISCOVERY_URL: z.string().optional(),
	OIDC_CLIENT_ID: z.string().optional(),
	OIDC_CLIENT_SECRET: z.string().optional(),
	OIDC_SCOPES: z.string().optional(),
	OIDC_AUTH_DOMAINS: z.string().optional(),
	OIDC_PKCE: z.string().optional(),
	OIDC_PROMPT: z.preprocess(
		blankToUndefined,
		z.enum(['select_account', 'login', 'consent', 'none', 'omit']).optional(),
	),
	OIDC_GROUPS_CLAIM: z.string().optional(),
	OIDC_GROUP_NAO_ROLE_MAPPING: z.string().optional(),
	OIDC_GROUP_ROLE_MAPPING: z.string().optional(),
	OIDC_GROUP_NAO_GROUP_MAPPING: z
		.string()
		.optional()
		.refine((value) => parseOidcGroupNaoGroupMapping(value).status === 'valid', {
			message:
				'OIDC_GROUP_NAO_GROUP_MAPPING must be comma-separated oidc-group:project-scope:nao-user-group entries without commas or colons in values',
		}),
	SSO_SESSION_MAX_AGE: z.coerce.number().int().positive().optional(),

	SMTP_PASSWORD: z
		.string()
		.optional()
		.transform((value) => value || undefined),
	SMTP_HOST: optionalNonEmptyString,
	SMTP_PORT: z.preprocess(blankToUndefined, z.coerce.number().int().min(1).max(65_535).default(587)),
	SMTP_USER: optionalNonEmptyString,
	SMTP_MAIL_FROM: optionalNonEmptyString,
	SMTP_SSL: z.preprocess(
		blankToUndefined,
		z
			.enum(['true', 'false'])
			.default('false')
			.transform((value) => value === 'true'),
	),

	/**
	 * Declarative Slack setup: when SLACK_BOT_TOKEN is set, these seed the default project's Slack
	 * settings on boot (see seedSlackConfigFromEnv), replacing the manual Settings > Slack form.
	 * SLACK_TRANSPORT_MODE defaults to socket when SLACK_APP_TOKEN is present, webhook otherwise.
	 */
	SLACK_BOT_TOKEN: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	SLACK_SIGNING_SECRET: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	SLACK_APP_TOKEN: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	SLACK_TRANSPORT_MODE: z.enum(['webhook', 'socket']).optional(),

	FASTAPI_PORT: z.coerce.number().default(8005),
	/** On SIGTERM, how long /api/health reports unhealthy while still serving, so a load balancer can move traffic away. */
	SHUTDOWN_DRAIN_DELAY_MS: z.coerce.number().int().nonnegative().default(0),
	APP_VERSION: z.string().default('dev'),
	APP_COMMIT: z.string().default('unknown'),
	APP_BUILD_DATE: z.string().default(''),

	NAO_DEFAULT_PROJECT_PATH: z.string().optional(),
	/**
	 * Comma-separated project paths a self-hosted instance starts with, shown in the project selector.
	 * Loading more than one project requires the Enterprise `multi-project` feature.
	 */
	NAO_PROJECT_PATHS: z
		.string()
		.optional()
		.transform((val) => parseCommaSeparatedList(val)),
	/**
	 * Comma-separated gs:// and s3:// prefixes nao may read with its own cloud credentials, whatever the file is.
	 * A project admin can only add buckets inside them to its readable sources; https sources need no operator setting.
	 */
	NAO_READABLE_BUCKETS: z.string().optional().transform(parseReadableBuckets),
	NAO_MODE: z.enum(['self-hosted', 'cloud']).default('self-hosted'),
	/** `shadow` reports excess calls as security signals without refusing them. Defaults to `shadow` on cloud, `off` elsewhere. */
	NAO_RATE_LIMIT_MODE: z.enum(['off', 'shadow', 'enforce']).optional(),
	NAO_PROJECTS_DIR: z.string().default('./projects'),
	NAO_SYNC_MAX_RUNTIME_HOURS: z.coerce.number().positive().default(24),
	NAO_SYNC_MAX_FILE_SIZE_MB: z.coerce.number().positive().default(500),
	NAO_SYNC_MAX_OUTPUT_SIZE_GB: z.coerce.number().int().positive().default(8),
	NAO_SYNC_MAX_OUTPUT_FILES: z.coerce.number().int().positive().default(20_000),
	NAO_SYNC_APPROVED_PRIVATE_WAREHOUSE_HOSTS: projectHostApprovals,
	/** Enables the internal cloud backoffice API and is only honoured when NAO_MODE=cloud. */
	NAO_BACKOFFICE_API_KEY: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.string().min(32).optional()),
	NAO_MANAGED_OPENAI_API_KEY: optionalNonEmptyString,
	OPENAI_APPS_CHALLENGE_TOKEN: optionalNonEmptyString,
	/** Base URL of the optional private service that allows, blocks or holds nao cloud signups; needs the token, unreachable means allowed. */
	SIGNUP_SCREENING_URL: optionalNonEmptyString.pipe(z.url().optional()),
	SIGNUP_SCREENING_TOKEN: optionalNonEmptyString,
	NAO_CORE_VERSION: z.string().optional(),
	NAO_CONTEXT_SOURCE: z.enum(['local', 'git', 'api']).optional(),
	NAO_CONTEXT_GIT_URL: z.string().optional(),
	NAO_CONTEXT_GIT_BRANCH: z.string().optional(),
	NAO_CONTEXT_GIT_SUBPATH: z.string().optional(),
	NAO_CONTEXT_GIT_TOKEN: z.string().optional(),
	NAO_CONTEXT_GIT_SSH_KEY: z.string().optional(),
	NAO_CONTEXT_GIT_PLATFORM: z.enum(['github', 'gitlab', 'bitbucket']).optional(),
	/**
	 * Set to false to turn off branch management of the repositories `nao sync` copies into the context: their branches
	 * can no longer be picked in the Context Hub changes or tested. Their files stay in the context.
	 */
	NAO_CONTEXT_SYNCED_REPOS_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	CLOUD_BILLING_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),
	STRIPE_SECRET_KEY: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	STRIPE_WEBHOOK_SECRET: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	STRIPE_CONFIG: z.preprocess(
		blankToUndefined,
		z
			.string()
			.transform((value, ctx) => {
				try {
					return JSON.parse(value) as unknown;
				} catch {
					ctx.addIssue({ code: 'custom', message: 'STRIPE_CONFIG must be valid JSON' });
					return z.NEVER;
				}
			})
			.pipe(stripeConfigSchema)
			.optional(),
	),

	NAO_STORAGE_BACKEND: z.enum(['none', 'local', 's3']).default('local'),
	NAO_STORAGE_LOCAL_PATH: z.string().default('./storage'),
	NAO_STORAGE_S3_BUCKET: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	NAO_STORAGE_S3_REGION: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	NAO_STORAGE_S3_ENDPOINT: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'NAO_STORAGE_S3_ENDPOINT must be a valid URL' }).optional()),
	NAO_STORAGE_S3_PREFIX: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	NAO_STORAGE_S3_ACCESS_KEY_ID: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	NAO_STORAGE_S3_SECRET_ACCESS_KEY: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	NAO_STORAGE_S3_FORCE_PATH_STYLE: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),
	NAO_STORAGE_MAX_FILE_SIZE_MB: z.coerce
		.number({ message: 'NAO_STORAGE_MAX_FILE_SIZE_MB must be a number of megabytes' })
		.positive({ message: 'NAO_STORAGE_MAX_FILE_SIZE_MB must be greater than 0' })
		.default(10),

	/**
	 * Where DuckDB extensions were pre-installed at image build time. Set so that spreadsheet
	 * support works with no network at query time, since the query runs with external access off.
	 */
	DUCKDB_EXTENSION_DIR: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),

	NAO_LICENSE: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),

	/**
	 * Default for the MCP endpoint toggle (Settings > MCP Endpoint) while a project has no stored
	 * settings — lets a deployment come up with the endpoint already enabled. Once an admin saves
	 * the settings, the stored value wins and this is ignored.
	 */
	MCP_ENDPOINT_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.transform((val) => (val === undefined ? undefined : val === 'true')),

	/**
	 * Public base URL external MCP clients connect to, when it differs from BETTER_AUTH_URL — e.g.
	 * a deployment that serves the MCP endpoint on an internet-facing host while the UI stays on a
	 * private/VPN-only host. Its `/mcp` URL is added to the OAuth token audiences, and the
	 * protected-resource metadata + WWW-Authenticate header advertise whichever host the client
	 * used. Leave unset for single-host deployments.
	 */
	MCP_PUBLIC_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'MCP_PUBLIC_URL must be a valid URL' }).optional()),

	/**
	 * Whether unauthenticated OAuth dynamic client registration (POST /api/auth/oauth2/register) is
	 * allowed. MCP clients that self-register (Claude, Cursor, …) rely on it, so it defaults to true.
	 * Self-hosted deployments that connect only via manually-created confidential clients can set it
	 * to "false" to shrink the attack surface.
	 */
	ALLOW_UNAUTHENTICATED_DCR: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	/**
	 * Lifetime (in seconds) of OAuth access tokens issued to MCP clients. Access tokens are
	 * bearer credentials, so a shorter lifetime limits how long a leaked token stays usable
	 * (refresh tokens cover renewal). Defaults to 24h to preserve prior behavior.
	 */
	MCP_ACCESS_TOKEN_TTL: z.coerce.number().int().positive().default(86400),

	/**
	 * Lifetime (in seconds) of OAuth refresh tokens issued to MCP clients. Defaults to 7d.
	 */
	MCP_REFRESH_TOKEN_TTL: z.coerce.number().int().positive().default(604800),

	POSTHOG_KEY: z.string().optional(),
	POSTHOG_HOST: z.url({ message: 'POSTHOG_HOST must be a valid URL' }).optional(),
	POSTHOG_DISABLED: z
		.enum(['true', 'false'])
		.optional()
		.transform((val) => val === 'true'),

	/**
	 * Comma-separated providers to keep out of the deployment entirely, regardless of where their
	 * credentials come from. Ambient credentials otherwise auto-register providers — e.g. EKS IRSA
	 * sets AWS_WEB_IDENTITY_TOKEN_FILE on every pod, which surfaces Bedrock even when the role has
	 * no Bedrock permissions. Accepts provider kinds and named instances (openaiCompatible/name).
	 */
	DISABLED_PROVIDERS: z
		.string()
		.optional()
		.transform((val) => parseCommaSeparatedList(val))
		.refine((providers) => providers.every(isLlmProvider), {
			message: `DISABLED_PROVIDERS must be a comma-separated list of provider kinds (${LLM_PROVIDERS.join(', ')}) or named instances (${NAMED_PROVIDER_KIND}/<name>)`,
		}),

	LANGFUSE_PUBLIC_KEY: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	LANGFUSE_SECRET_KEY: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	LANGFUSE_BASE_URL: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'LANGFUSE_BASE_URL must be a valid URL' }).optional()),

	OTEL_EXPORTER_OTLP_ENDPOINT: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined)
		.pipe(z.url({ message: 'OTEL_EXPORTER_OTLP_ENDPOINT must be a valid URL' }).optional()),
	OTEL_SERVICE_NAME: z.string().default('nao'),

	/** Admin mode lets project admins question nao's own data. Off, no admin query runs, not even a saved one. */
	/** Login that admin mode queries run on, when the DB_URI user may not create roles. Postgres only. */
	ADMIN_MODE_DB_URI: z
		.string()
		.optional()
		.transform((val) => val?.trim() || undefined),
	ADMIN_MODE_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	AUTOMATIONS_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	CONTEXT_RECOMMENDATIONS_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	CUSTOM_STORIES_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('true')
		.transform((val) => val === 'true'),

	BETA_SUBAGENTS_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),

	BETA_CONTEXT_GRAPH_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),

	BETA_SQL_EDITOR_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.default('false')
		.transform((val) => val === 'true'),

	/** Internal Cmd+I issue reporter. Defaults to on in dev builds; it also needs the GitHub OAuth app. */
	NAO_APP_ISSUES_ENABLED: z
		.enum(['true', 'false'])
		.optional()
		.transform((val) => (val === undefined ? undefined : val === 'true')),
	NAO_APP_ISSUES_REPO: z.string().trim().min(1).default('getnao/nao'),
});

const rawEnvSchema = z.preprocess(resolveDeprecatedEnvAliases, baseRawEnvSchema);
const envSchema = rawEnvSchema
	.superRefine((data, ctx) => {
		if (isCloudBillingEnabled(data)) {
			for (const variable of ['STRIPE_SECRET_KEY', 'STRIPE_WEBHOOK_SECRET', 'STRIPE_CONFIG'] as const) {
				if (!data[variable]) {
					ctx.addIssue({
						code: 'custom',
						path: [variable],
						message: `${variable} is required when cloud billing is enabled`,
					});
				}
			}
		}

		if (!data.SLACK_BOT_TOKEN) {
			if (data.SLACK_SIGNING_SECRET || data.SLACK_APP_TOKEN || data.SLACK_TRANSPORT_MODE) {
				ctx.addIssue({
					code: 'custom',
					path: ['SLACK_BOT_TOKEN'],
					message: 'SLACK_BOT_TOKEN is required when other SLACK_* variables are set',
				});
			}
			return;
		}
		const transport = data.SLACK_TRANSPORT_MODE ?? (data.SLACK_APP_TOKEN ? 'socket' : 'webhook');
		if (transport === 'socket' && !data.SLACK_APP_TOKEN) {
			ctx.addIssue({
				code: 'custom',
				path: ['SLACK_APP_TOKEN'],
				message: 'SLACK_APP_TOKEN (xapp-...) is required when SLACK_TRANSPORT_MODE=socket',
			});
		}
		if (transport === 'webhook' && !data.SLACK_SIGNING_SECRET) {
			ctx.addIssue({
				code: 'custom',
				path: ['SLACK_SIGNING_SECRET'],
				message: 'SLACK_SIGNING_SECRET is required when Slack runs in webhook mode',
			});
		}
	})
	.superRefine((data, ctx) => {
		const fields = [
			'CLOUD_GITHUB_PROJECT_ORG',
			'CLOUD_GITHUB_PROJECT_APP_ID',
			'CLOUD_GITHUB_PROJECT_INSTALLATION_ID',
			'CLOUD_GITHUB_PROJECT_PRIVATE_KEY',
		] as const;
		const managedGithubIsConfigured = fields.some((field) => !!data[field]);
		if (data.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING || (data.NAO_MODE !== 'cloud' && !managedGithubIsConfigured)) {
			return;
		}

		for (const field of fields) {
			if (!data[field]) {
				ctx.addIssue({
					code: 'custom',
					path: [field],
					message:
						data.NAO_MODE === 'cloud'
							? `${field} is required when NAO_MODE=cloud`
							: `${field} is required when managed GitHub project provisioning is configured`,
				});
			}
		}
	})
	// Refresh tokens must outlive access tokens, otherwise a client can hold a valid
	// access token it can no longer renew once the refresh token has expired.
	.refine((e) => e.MCP_REFRESH_TOKEN_TTL > e.MCP_ACCESS_TOKEN_TTL, {
		message:
			'MCP_REFRESH_TOKEN_TTL must be greater than MCP_ACCESS_TOKEN_TTL so refresh tokens outlive access tokens',
		path: ['MCP_REFRESH_TOKEN_TTL'],
	})
	.refine((e) => !e.WRAPPED_SNAPSHOT_PATH || e.MODE === 'dev', {
		message: 'WRAPPED_SNAPSHOT_PATH serves one deck to every member, so it only works with MODE=dev',
		path: ['WRAPPED_SNAPSHOT_PATH'],
	});

const result = envSchema.safeParse(process.env);

if (!result.success) {
	for (const issue of result.error.issues) {
		const path = issue.path.join('.');
		console.error(`${path}: ${issue.message}`);
	}
	process.exit(1);
}

if (result.data.NAO_DEFAULT_PROJECT_PATH && result.data.NAO_MODE === 'cloud') {
	console.error('NAO_DEFAULT_PROJECT_PATH and NAO_MODE=cloud cannot be set at the same time.');
	process.exit(1);
}

if (result.data.NAO_PROJECT_PATHS.length > 0 && result.data.NAO_MODE === 'cloud') {
	console.error('NAO_PROJECT_PATHS and NAO_MODE=cloud cannot be set at the same time.');
	process.exit(1);
}

if (result.data.NAO_CONTEXT_SOURCE === 'git' && result.data.NAO_MODE === 'cloud') {
	console.error('NAO_CONTEXT_SOURCE=git cannot be set when NAO_MODE=cloud.');
	process.exit(1);
}

if (result.data.NAO_STORAGE_BACKEND === 's3' && !result.data.NAO_STORAGE_S3_BUCKET) {
	console.error('NAO_STORAGE_S3_BUCKET is required when NAO_STORAGE_BACKEND=s3.');
	process.exit(1);
}

export const env = result.data;

/** Read once, then hidden from the processes nao starts and from anything that looks up `process.env` by name. */
const MASTER_KEY_VARIABLES = [
	'NAO_ENCRYPTION_KEY',
	'NAO_ENCRYPTION_PREVIOUS_KEY',
	'NAO_ENCRYPTION_KMS_CREDENTIALS',
] as const;
for (const name of MASTER_KEY_VARIABLES) {
	delete process.env[name];
}

/**
 * TEST ONLY — re-parse `process.env` into the exported `env` object so tests
 * that mutate env vars between cases can observe the new values. Callers who
 * imported `env` keep seeing the live object because we mutate in place
 * rather than reassign.
 */
export function __reloadEnvForTesting(): void {
	const parsed = envSchema.safeParse(process.env);
	if (!parsed.success) {
		throw new Error(`Invalid env during test reload: ${parsed.error.message}`);
	}
	// Clear first: zod omits optional keys from its output when the input is
	// absent, so a bare Object.assign would leave the previous value in place.
	const mutable = env as Record<string, unknown>;
	for (const key of Object.keys(mutable)) {
		delete mutable[key];
	}
	Object.assign(env, parsed.data);
}

export const isCloud = env.NAO_MODE === 'cloud';
export const isSelfHosted = env.NAO_MODE === 'self-hosted';

export function isCloudBillingEnabled(
	data: Pick<z.output<typeof baseRawEnvSchema>, 'NAO_MODE' | 'CLOUD_BILLING_ENABLED'> = env,
): boolean {
	return data.NAO_MODE === 'cloud' && data.CLOUD_BILLING_ENABLED;
}

export function isCloudWelcomeEmailEnabled(
	data: Pick<
		z.output<typeof baseRawEnvSchema>,
		'NAO_MODE' | 'CLOUD_BILLING_ENABLED' | 'SMTP_HOST' | 'SMTP_MAIL_FROM' | 'SMTP_PASSWORD'
	> = env,
): boolean {
	return isCloudBillingEnabled(data) && Boolean(data.SMTP_HOST && data.SMTP_MAIL_FROM && data.SMTP_PASSWORD);
}

const normalizedBaseUrl = env.BETTER_AUTH_URL.replace(/\/+$/, '');
export const MCP_SERVER_URL = `${normalizedBaseUrl}/mcp`;

const normalizedMcpPublicUrl = env.MCP_PUBLIC_URL?.replace(/\/+$/, '');
/** The public MCP origin (MCP_PUBLIC_URL without a trailing slash), when set. */
export const MCP_PUBLIC_ORIGIN = normalizedMcpPublicUrl;
/** The `/mcp` URL on the public host, when MCP_PUBLIC_URL is set. */
export const MCP_PUBLIC_SERVER_URL = normalizedMcpPublicUrl ? `${normalizedMcpPublicUrl}/mcp` : undefined;
/** OAuth resource identifiers the token endpoint accepts (RFC 8707 audiences). */
export const MCP_VALID_AUDIENCES = [
	env.BETTER_AUTH_URL,
	MCP_SERVER_URL,
	...(MCP_PUBLIC_SERVER_URL ? [MCP_PUBLIC_SERVER_URL] : []),
];
/** Audiences a bearer token may carry to call /mcp — the MCP resource URLs, on either host. */
export const MCP_TOKEN_AUDIENCES = [MCP_SERVER_URL, ...(MCP_PUBLIC_SERVER_URL ? [MCP_PUBLIC_SERVER_URL] : [])];

// URL normalizes host to lowercase; compare request hosts case-insensitively to match.
const mcpPublicHost = normalizedMcpPublicUrl ? new URL(normalizedMcpPublicUrl).host : undefined;

/**
 * The origin a client is talking to, so the protected-resource metadata and WWW-Authenticate
 * header advertise the host actually in use. Returns the public MCP origin when the request came in
 * on it, else BETTER_AUTH_URL — never an arbitrary Host header, so only known origins are advertised.
 */
export function resolveMcpFacingOrigin(requestHost: string | undefined): string {
	if (normalizedMcpPublicUrl && isMcpPublicHost(requestHost)) {
		return normalizedMcpPublicUrl;
	}
	return normalizedBaseUrl;
}

/** Whether the request came in on the public MCP host (MCP_PUBLIC_URL). */
export function isMcpPublicHost(requestHost: string | undefined): boolean {
	return Boolean(mcpPublicHost && requestHost && requestHost.toLowerCase() === mcpPublicHost);
}

export function noProjectMessage(): string {
	return isCloud
		? 'No project configured. Create a project or ask your organization admin to add you to one.'
		: 'No project configured. Set NAO_DEFAULT_PROJECT_PATH or NAO_PROJECT_PATHS environment variable.';
}
