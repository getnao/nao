import {
	DEFAULT_USER_GROUP_CONFIG,
	type DefaultModelSettings,
	type MapSettings,
	type McpChartEmbedStoredConfig,
	type McpMapEmbedStoredConfig,
	type SsoGroupProvider,
	type StoredDatabaseContextAccess,
	type StoredLegacyDatabaseContextAccessV1,
	type StoredLegacyDatabaseContextAccessV2,
	type StoredProjectColumnSecurity,
	type StoredProjectRowSecurity,
	type StoredUserGroupColumnPolicies,
	type StoredUserGroupConfig,
	type StoredUserGroupContextAccess,
	type StoredUserGroupRowPolicies,
	type StoredUserGroupSsoMappings,
} from '@nao/shared';
import type { DisplaySettings } from '@nao/shared/date';
import type { SidebarMenu } from '@nao/shared/sidebar-menu';
import { STORY_APP_KINDS, STORY_STATE_SCOPES } from '@nao/shared/story-app';
import type { StoryThemePair } from '@nao/shared/story-theme';
import type { StoryThemeGeneration } from '@nao/shared/story-theme-generation';
import type { executeSemanticQuery } from '@nao/shared/tools';
import type {
	AnalyticsEventMetadata,
	AutomationEventTriggers,
	CitationData,
	LlmAccessMode,
	LlmModelIdsByConfig,
	LlmProvider,
	NotificationChannel,
	RepoProvider,
} from '@nao/shared/types';
import {
	ANALYTICS_ASSET_TYPES,
	ANALYTICS_EVENT_TYPES,
	BUDGET_PERIODS,
	CHAT_REVIEW_STATUSES,
	FOLDER_SYSTEM_TYPE,
	FOLDER_VISIBILITY,
	LLM_ACCESS_MODES,
	MEMBER_BUDGET_PERIODS,
	NOTIFICATION_CATEGORIES,
	RECIPIENT_MODES,
	ROW_SECURITY_BYPASS_STATUSES,
	SHARE_ROLES,
	SHARE_VISIBILITY,
	STORY_ACTIONS,
	STORY_FORMATS,
	STORY_SOURCES,
	STORY_VERSION_ORIGINS,
	USER_ROLES,
} from '@nao/shared/types';
import { type ProviderMetadata } from 'ai';
import { sql } from 'drizzle-orm';
import {
	type AnySQLiteColumn,
	check,
	foreignKey,
	index,
	integer,
	primaryKey,
	real,
	sqliteTable,
	text,
	unique,
	uniqueIndex,
} from 'drizzle-orm/sqlite-core';

import { AgentSettings } from '../types/agent-settings';
import {
	AUTOMATION_RUN_STATUSES,
	AUTOMATION_RUN_TRIGGERS,
	AutomationIntegrationConfig,
	AutomationIntegrationResult,
} from '../types/automation';
import { BILLING_STATUSES } from '../types/billing';
import { ForkMetadata, MESSAGE_SOURCES, StopReason, ToolState, UIMessagePartType } from '../types/chat';
import {
	CONTEXT_RECOMMENDATION_CATEGORIES,
	CONTEXT_RECOMMENDATION_FIX_KINDS,
	CONTEXT_RECOMMENDATION_FIX_TARGETS,
	CONTEXT_RECOMMENDATION_FREQUENCIES,
	CONTEXT_RECOMMENDATION_ROOT_CAUSE_KINDS,
	CONTEXT_RECOMMENDATION_RUN_STATUSES,
	CONTEXT_RECOMMENDATION_RUN_TRIGGERS,
	CONTEXT_RECOMMENDATION_STATUSES,
	ProposedEdit,
	RecommendationImpact,
	RecommendationInsight,
} from '../types/context-recommendation';
import type { DecisionProvider } from '../types/decision';
import {
	type ActiveEffort,
	LLM_CREDENTIAL_SOURCES,
	LLM_INFERENCE_TYPES,
	type LlmCredentialSource,
	type ModelSettingsMap,
} from '../types/llm';
import { LOG_LEVELS, LOG_SOURCES } from '../types/log';
import {
	CREDIT_GRANT_TYPES,
	CREDIT_LEDGER_ENTRY_TYPES,
	type CreditGrantType,
	type CreditLedgerEntryType,
	MANAGED_AI_USAGE_CATEGORIES,
	MANAGED_AI_USAGE_COST_SOURCES,
	MANAGED_AI_USAGE_STATUSES,
	type ManagedAiUsageCategory,
	type ManagedAiUsageCostSource,
	type ManagedAiUsageStatus,
} from '../types/managed-ai-usage';
import { McpEndpointSettings } from '../types/mcp-endpoint';
import { MEMORY_CATEGORIES } from '../types/memory';
import {
	DiscordSettings,
	MattermostSettings,
	SlackSettings,
	TeamsSettings,
	TelegramSettings,
	WhatsappSettings,
} from '../types/messaging-provider';
import {
	EXAMPLE_CHAT_ALLOWANCE_SCOPES,
	type ExampleChatAllowanceScope,
} from '../types/onboarding/example-chat-allowance';
import {
	WAREHOUSE_CONNECTION_CHECK_OUTCOMES,
	WAREHOUSE_PROVISIONING_STATUSES,
	type WarehouseProvisioningBusinessContext,
	type WarehouseProvisioningModelSelection,
	type WarehouseProvisioningStep,
	type WarehouseProvisioningWarning,
} from '../types/onboarding/warehouse-provisioning';
import { ORG_ROLES } from '../types/organization';
import type { StoryQuerySources } from '../types/story-cache';
import {
	StoredTestRunPlan,
	TEST_CONTEXT_VARIANTS,
	TEST_RUN_STATUSES,
	TEST_RUN_TRIGGERS,
	TestContextChange,
	TestRunModels,
	TestRunResultDetails,
} from '../types/test-run';
import type { StoredUserPreferences } from '../types/usage';
import { USER_SKILL_SHARE_STATUSES } from '../types/user-skill';
import type { WarehouseProvider } from '../types/warehouse';
import type { WrappedDeck, WrappedSummary } from '../wrapped/types';
import { sqliteEncryptedText } from './encrypted-text';

export const user = sqliteTable('user', {
	id: text('id').primaryKey(),
	name: text('name').notNull(),
	email: text('email').notNull().unique(),
	emailVerified: integer('email_verified', { mode: 'boolean' }).default(false).notNull(),
	image: text('image'),
	requiresPasswordReset: integer('requires_password_reset', { mode: 'boolean' }).default(false).notNull(),
	memoryEnabled: integer('memory_enabled', { mode: 'boolean' }).default(true).notNull(),
	messagingProviderCode: text('messaging_provider_code').unique(),
	githubAccessToken: text('github_access_token'),
	gitlabAccessToken: text('gitlab_access_token'),
	deactivatedAt: integer('deactivated_at', { mode: 'timestamp_ms' }),
	twoFactorEnabled: integer('two_factor_enabled', { mode: 'boolean' }).default(false).notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

export const userPreference = sqliteTable('user_preference', {
	userId: text('user_id')
		.primaryKey()
		.references(() => user.id, { onDelete: 'cascade' }),
	preferences: text('preferences', { mode: 'json' }).$type<StoredUserPreferences>().notNull().default({}),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

export const session = sqliteTable(
	'session',
	{
		id: text('id').primaryKey(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		token: text('token').notNull().unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
		ipAddress: text('ip_address'),
		userAgent: text('user_agent'),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
	},
	(table) => [index('session_userId_idx').on(table.userId)],
);

export const account = sqliteTable(
	'account',
	{
		id: text('id').primaryKey(),
		accountId: text('account_id').notNull(),
		providerId: text('provider_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		idToken: text('id_token'),
		accessTokenExpiresAt: integer('access_token_expires_at', {
			mode: 'timestamp_ms',
		}),
		refreshTokenExpiresAt: integer('refresh_token_expires_at', {
			mode: 'timestamp_ms',
		}),
		scope: text('scope'),
		password: text('password'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [index('account_userId_idx').on(table.userId)],
);

export const verification = sqliteTable(
	'verification',
	{
		id: text('id').primaryKey(),
		identifier: text('identifier').notNull(),
		value: text('value').notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(table) => [index('verification_identifier_idx').on(table.identifier)],
);

export const twoFactor = sqliteTable(
	'two_factor',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		secret: text('secret').notNull(),
		backupCodes: text('backup_codes').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		verified: integer('verified', { mode: 'boolean' }).default(true).notNull(),
		failedVerificationCount: integer('failed_verification_count').default(0).notNull(),
		lockedUntil: integer('locked_until', { mode: 'timestamp_ms' }),
	},
	(table) => [uniqueIndex('two_factor_user_id_unique').on(table.userId)],
);

export const organization = sqliteTable('organization', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	name: text('name').notNull(),
	slug: text('slug').notNull().unique(),
	// SSO config
	googleClientId: text('google_client_id'),
	googleClientSecret: text('google_client_secret'),
	googleAuthDomains: text('google_auth_domains'), // comma-separated list
	bypassBilling: integer('bypass_billing', { mode: 'boolean' }).default(false).notNull(),
	license: text('license'),
	twoFactorRequired: integer('two_factor_required', { mode: 'boolean' }).default(false).notNull(),
	twoFactorEmailCodes: integer('two_factor_email_codes', { mode: 'boolean' }).default(true).notNull(),
	/** Admins of an Enterprise-licensed instance can turn the yearly Wrapped off; without a license it stays on. */
	wrappedEnabled: integer('wrapped_enabled', { mode: 'boolean' }).default(true).notNull(),
	/** Set from the cloud backoffice: the organization is hidden and every background run stops. */
	deactivatedAt: integer('deactivated_at', { mode: 'timestamp_ms' }),

	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const organizationBilling = sqliteTable('organization_billing', {
	orgId: text('org_id')
		.primaryKey()
		.references(() => organization.id, { onDelete: 'cascade' }),
	billingPlan: text('billing_plan'),
	billingStatus: text('billing_status', { enum: BILLING_STATUSES }),
	trialStartedAt: integer('trial_started_at', { mode: 'timestamp_ms' }),
	trialEndsAt: integer('trial_ends_at', { mode: 'timestamp_ms' }),
	stripeCustomerId: text('stripe_customer_id').unique(),
	stripeSubscriptionId: text('stripe_subscription_id').unique(),
	stripePriceId: text('stripe_price_id'),
	seatQuantity: integer('seat_quantity'),
	stripeSubscriptionScheduleId: text('stripe_subscription_schedule_id'),
	pendingBillingPlan: text('pending_billing_plan'),
	pendingSeatQuantity: integer('pending_seat_quantity'),
	pendingFreeSeatUserIds: text('pending_free_seat_user_ids', { mode: 'json' }).$type<string[]>(),
	currentPeriodStartsAt: integer('current_period_starts_at', { mode: 'timestamp_ms' }),
	currentPeriodEndsAt: integer('current_period_ends_at', { mode: 'timestamp_ms' }),
	cancellationScheduled: integer('cancellation_scheduled', { mode: 'boolean' }),
	hasDefaultPaymentMethod: integer('has_default_payment_method', { mode: 'boolean' }),
	billingAccessEndsAt: integer('billing_access_ends_at', { mode: 'timestamp_ms' }),
	billingUpdatedAt: integer('billing_updated_at', { mode: 'timestamp_ms' }),
	billingSyncToken: text('billing_sync_token'),
});

export const cloudBillingPolicy = sqliteTable(
	'cloud_billing_policy',
	{
		id: text('id').primaryKey(),
		trialDays: integer('trial_days').notNull().default(14),
		freeSeatLimit: integer('free_seat_limit').notNull().default(3),
		teamMinSeats: integer('team_min_seats').notNull().default(4),
		teamMaxSeats: integer('team_max_seats').notNull().default(40),
		creditTopUpMinCents: integer('credit_top_up_min_cents').notNull().default(2_000),
		creditTopUpMaxCents: integer('credit_top_up_max_cents').notNull().default(50_000),
		platformFeeBasisPoints: integer('platform_fee_basis_points').notNull().default(500),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	() => [
		check(
			'cloud_billing_policy_valid',
			sql`trial_days > 0 AND free_seat_limit >= 0 AND team_min_seats > 0 AND team_min_seats <= team_max_seats AND credit_top_up_min_cents > 0 AND credit_top_up_min_cents <= credit_top_up_max_cents AND platform_fee_basis_points BETWEEN 0 AND 10000`,
		),
	],
);

export const stripeWebhookEvent = sqliteTable('stripe_webhook_event', {
	id: text('id').primaryKey(),
	type: text('type').notNull(),
	stripeObjectId: text('stripe_object_id'),
	livemode: integer('livemode', { mode: 'boolean' }).notNull(),
	receivedAt: integer('received_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	processedAt: integer('processed_at', { mode: 'timestamp_ms' }),
	lastError: text('last_error'),
});

export const orgMember = sqliteTable(
	'org_member',
	{
		orgId: text('org_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		role: text('role', { enum: ORG_ROLES }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.userId] }), index('org_member_userId_idx').on(t.userId)],
);

export const organizationSeatState = sqliteTable(
	'organization_seat_state',
	{
		orgId: text('org_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		selectedAt: integer('selected_at', { mode: 'timestamp_ms' }),
		selectionExplicit: integer('selection_explicit', { mode: 'boolean' }).default(false).notNull(),
		isReadOnly: integer('is_read_only', { mode: 'boolean' }).default(false).notNull(),
		ownerNotifiedAt: integer('owner_notified_at', { mode: 'timestamp_ms' }),
		adminNotifiedAt: integer('admin_notified_at', { mode: 'timestamp_ms' }),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.userId] }), index('organization_seat_state_userId_idx').on(t.userId)],
);

export const project = sqliteTable(
	'project',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		orgId: text('org_id').references(() => organization.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		type: text('type', { enum: ['local'] }).notNull(),
		path: text('path'),
		agentSettings: text('agent_settings', { mode: 'json' }).$type<AgentSettings>(),
		enabledMcpTools: text('enabled_tools', { mode: 'json' }).$type<string[]>().notNull().default([]),
		knownMcpServers: text('known_mcp_servers', { mode: 'json' }).$type<string[]>().notNull().default([]),
		disabledMcpServers: text('disabled_mcp_servers', { mode: 'json' }).$type<string[]>().notNull().default([]),
		disabledMcpTools: text('disabled_mcp_tools', { mode: 'json' }).$type<string[]>().notNull().default([]),

		envVars: text('env_vars', { mode: 'json' }).$type<Record<string, string>>().notNull().default({}),

		slackSettings: text('slack_settings', { mode: 'json' }).$type<SlackSettings>(),
		teamsSettings: text('teams_settings', { mode: 'json' }).$type<TeamsSettings>(),
		telegramSettings: text('telegram_settings', { mode: 'json' }).$type<TelegramSettings>(),
		mattermostSettings: text('mattermost_settings', { mode: 'json' }).$type<MattermostSettings>(),
		discordSettings: text('discord_settings', { mode: 'json' }).$type<DiscordSettings>(),
		whatsappSettings: text('whatsapp_settings', { mode: 'json' }).$type<WhatsappSettings>(),
		mcpEndpointSettings: text('mcp_endpoint_settings', { mode: 'json' }).$type<McpEndpointSettings>(),
		displaySettings: text('display_settings', { mode: 'json' }).$type<DisplaySettings>(),
		mapSettings: text('map_settings', { mode: 'json' }).$type<MapSettings>(),
		menuSettings: text('menu_settings', { mode: 'json' }).$type<SidebarMenu>(),
		defaultModels: text('default_models', { mode: 'json' }).$type<DefaultModelSettings>(),
		llmAccessMode: text('llm_access_mode', { enum: LLM_ACCESS_MODES })
			.$type<LlmAccessMode>()
			.notNull()
			.default('project'),
		columnSecurity: text('column_security', { mode: 'json' }).$type<StoredProjectColumnSecurity>(),
		rowSecurity: text('row_security', { mode: 'json' }).$type<StoredProjectRowSecurity>(),
		viewerCacheRevision: integer('viewer_cache_revision').notNull().default(0),
		userGroupsConfigAppliedAt: integer('user_groups_config_applied_at', { mode: 'timestamp_ms' }),
		/** Set from the cloud backoffice: the project is hidden and every background run stops. */
		deactivatedAt: integer('deactivated_at', { mode: 'timestamp_ms' }),

		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
		deployedAt: integer('deployed_at', { mode: 'timestamp_ms' }),
	},
	(t) => [
		check('local_project_path_required', sql`CASE WHEN "type" = 'local' THEN "path" IS NOT NULL ELSE TRUE END`),
		index('project_orgId_idx').on(t.orgId),
	],
);

export const projectWhatsappLink = sqliteTable(
	'project_whatsapp_link',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		whatsappUserId: text('whatsapp_user_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.projectId, t.whatsappUserId] }),
		index('project_whatsapp_link_userId_idx').on(t.userId),
	],
);

export const projectDiscordLink = sqliteTable(
	'project_discord_link',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		discordUserId: text('discord_user_id').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.projectId, t.discordUserId] }),
		index('project_discord_link_userId_idx').on(t.userId),
	],
);

export const projectWarehouseCredentials = sqliteTable(
	'project_warehouse_credentials',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		connectionName: text('connection_name').notNull(),
		provider: text('provider').$type<WarehouseProvider>().notNull(),
		encryptedCredentials: text('encrypted_credentials').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.projectId, t.connectionName] })],
);

export const warehouseProvisioningJob = sqliteTable(
	'warehouse_provisioning_job',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		orgId: text('org_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		onboardingChatId: text('onboarding_chat_id'),
		projectId: text('project_id').references(() => project.id, { onDelete: 'set null' }),
		projectName: text('project_name').notNull(),
		provider: text('provider').$type<WarehouseProvider>().notNull(),
		encryptedCredentials: text('encrypted_credentials'),
		businessContext: text('business_context', { mode: 'json' }).$type<WarehouseProvisioningBusinessContext>(),
		modelSelection: text('model_selection', { mode: 'json' }).$type<WarehouseProvisioningModelSelection>(),
		warnings: text('warnings', { mode: 'json' }).$type<WarehouseProvisioningWarning[]>(),
		modelProjectId: text('model_project_id'),
		status: text('status', { enum: WAREHOUSE_PROVISIONING_STATUSES }).notNull().default('queued'),
		failedStatus: text('failed_status', { enum: WAREHOUSE_PROVISIONING_STATUSES }),
		steps: text('steps', { mode: 'json' }).$type<WarehouseProvisioningStep[]>(),
		logs: text('logs'),
		error: text('error'),
		errorDetail: text('error_detail'),
		temporaryDirectory: text('temporary_directory'),
		lockedBy: text('locked_by'),
		lockedAt: integer('locked_at', { mode: 'timestamp_ms' }),
		attempts: integer('attempts').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
		finishedAt: integer('finished_at', { mode: 'timestamp_ms' }),
	},
	(t) => [
		index('warehouse_provisioning_job_userId_idx').on(t.userId),
		index('warehouse_provisioning_job_status_idx').on(t.status),
		uniqueIndex('warehouse_provisioning_job_active_user_idx')
			.on(t.userId)
			.where(sql`${t.status} NOT IN ('ready', 'failed', 'cancelled')`),
	],
);

export const warehouseConnectionCheck = sqliteTable(
	'warehouse_connection_check',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		provider: text('provider').$type<WarehouseProvider>().notNull(),
		outcome: text('outcome', { enum: WAREHOUSE_CONNECTION_CHECK_OUTCOMES }).notNull(),
		error: text('error'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('warehouse_connection_check_userId_idx').on(t.userId)],
);

export const chat = sqliteTable(
	'chat',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		title: text('title').notNull().default('New Conversation'),
		isStarred: integer('is_starred', { mode: 'boolean' }).default(false).notNull(),
		deletedAt: integer('deleted_at', { mode: 'timestamp_ms' }),
		slackThreadId: text('slack_thread_id'),
		teamsThreadId: text('teams_thread_id'),
		telegramThreadId: text('telegram_thread_id'),
		mattermostThreadId: text('mattermost_thread_id'),
		discordThreadId: text('discord_thread_id'),
		whatsappThreadId: text('whatsapp_thread_id'),
		forkMetadata: text('fork_metadata', { mode: 'json' }).$type<ForkMetadata>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(table) => [
		index('chat_userId_idx').on(table.userId),
		index('chat_projectId_idx').on(table.projectId),
		index('chat_slack_thread_idx').on(table.slackThreadId),
		index('chat_teams_thread_idx').on(table.teamsThreadId),
		index('chat_telegram_thread_idx').on(table.telegramThreadId),
		index('chat_mattermost_thread_idx').on(table.mattermostThreadId),
		index('chat_discord_thread_idx').on(table.discordThreadId),
		index('chat_whatsapp_thread_idx').on(table.whatsappThreadId),
	],
);

/** Per-user triage of a chat in the tasks sidebar: own chats, chats shared with the user and automation runs. */
export const chatTaskState = sqliteTable(
	'chat_task_state',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		chatId: text('chat_id')
			.notNull()
			.references(() => chat.id, { onDelete: 'cascade' }),
		settledAt: integer('settled_at', { mode: 'timestamp_ms' }),
		snoozedUntil: integer('snoozed_until', { mode: 'timestamp_ms' }),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.chatId] }), index('chat_task_state_chatId_idx').on(t.chatId)],
);

export const chatMessage = sqliteTable(
	'chat_message',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		chatId: text('chat_id')
			.notNull()
			.references(() => chat.id, { onDelete: 'cascade' }),
		senderUserId: text('sender_user_id').references(() => user.id, { onDelete: 'set null' }),
		role: text('role', { enum: ['user', 'assistant', 'system'] }).notNull(),
		stopReason: text('stop_reason').$type<StopReason>(),
		errorMessage: text('error_message'),
		llmProvider: text('llm_provider').$type<LlmProvider>(),
		llmModelId: text('llm_model_id'),
		llmConfigId: text('llm_config_id'),
		supersededAt: integer('superseded_at', { mode: 'timestamp_ms' }),
		versionGroupId: text('version_group_id'),
		source: text('source', { enum: MESSAGE_SOURCES }),
		isForked: integer('isForked', { mode: 'boolean' }),
		citations: text('citations', { mode: 'json' }).$type<CitationData[]>(),
		discordMessageId: text('discord_message_id'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),

		// Token usage columns
		inputTotalTokens: integer('input_total_tokens'),
		inputNoCacheTokens: integer('input_no_cache_tokens'),
		inputCacheReadTokens: integer('input_cache_read_tokens'),
		inputCacheWriteTokens: integer('input_cache_write_tokens'),
		outputTotalTokens: integer('output_total_tokens'),
		outputTextTokens: integer('output_text_tokens'),
		outputReasoningTokens: integer('output_reasoning_tokens'),
		totalTokens: integer('total_tokens'),
	},
	(table) => [
		index('chat_message_chatId_idx').on(table.chatId),
		index('chat_message_chatId_createdAt_idx').on(table.chatId, table.createdAt),
		index('chat_message_createdAt_idx').on(table.createdAt),
		index('chat_message_versionGroupId_idx').on(table.versionGroupId),
		index('chat_message_senderUserId_idx').on(table.senderUserId),
		index('chat_message_discordMessageId_idx').on(table.discordMessageId),
	],
);

export const messagePart = sqliteTable(
	'message_part',
	{
		id: text('id')
			.primaryKey()
			.$defaultFn(() => crypto.randomUUID()),
		messageId: text('message_id')
			.references(() => chatMessage.id, { onDelete: 'cascade' })
			.notNull(),
		order: integer('order').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		type: text('type').$type<UIMessagePartType>().notNull(),

		// text columns
		text: text('text'),
		reasoningText: text('reasoning_text'),

		// tool call columns
		toolCallId: text('tool_call_id').unique(),
		toolName: text('tool_name'),
		toolState: text('tool_state').$type<ToolState>(),
		toolErrorText: text('tool_error_text'),
		toolInput: text('tool_input', { mode: 'json' }).$type<unknown>(),
		toolRawInput: text('tool_raw_input', { mode: 'json' }).$type<unknown>(),
		toolOutput: text('tool_output', { mode: 'json' }).$type<unknown>(),
		// tool_md_output: text('tool_md_output'),

		// query tool columns: the result id, and its first rows when the result is too large to load with the chat
		queryId: text('query_id'),
		toolOutputPreview: text('tool_output_preview', { mode: 'json' }).$type<unknown>(),

		// tool approval columns
		toolApprovalId: text('tool_approval_id'),
		toolApprovalApproved: integer('tool_approval_approved', { mode: 'boolean' }),
		toolApprovalReason: text('tool_approval_reason'),

		// provider metadata columns
		toolProviderMetadata: text('tool_provider_metadata', { mode: 'json' }).$type<ProviderMetadata>(),
		providerMetadata: text('provider_metadata', { mode: 'json' }).$type<ProviderMetadata>(),

		// file columns: images live in message_image, other attachments in permanent storage
		mediaType: text('media_type'),
		imageId: text('image_id').references(() => messageImage.id, { onDelete: 'set null' }),
		storagePath: text('storage_path'),
		filename: text('filename'),
	},
	(t) => [
		index('parts_message_id_idx').on(t.messageId),
		index('parts_message_id_order_idx').on(t.messageId, t.order),
		index('parts_query_id_idx').on(t.queryId),
		check('text_required_if_type_is_text', sql`CASE WHEN type = 'text' THEN text IS NOT NULL ELSE TRUE END`),
		check(
			'reasoning_text_required_if_type_is_reasoning',
			sql`CASE WHEN type = 'reasoning' THEN reasoning_text IS NOT NULL ELSE TRUE END`,
		),
		check(
			'tool_call_fields_required',
			sql`CASE WHEN type LIKE 'tool-%' THEN tool_call_id IS NOT NULL AND tool_state IS NOT NULL ELSE TRUE END`,
		),
		check('file_fields_required', sql`CASE WHEN type = 'file' THEN media_type IS NOT NULL ELSE TRUE END`),
	],
);

export const messageFeedback = sqliteTable('message_feedback', {
	messageId: text('message_id')
		.primaryKey()
		.references(() => chatMessage.id, { onDelete: 'cascade' }),
	vote: text('vote', { enum: ['up', 'down'] }).notNull(),
	explanation: text('explanation'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const chatReview = sqliteTable(
	'chat_review',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		chatId: text('chat_id')
			.notNull()
			.references(() => chat.id, { onDelete: 'cascade' }),
		messageId: text('message_id')
			.notNull()
			.references(() => chatMessage.id, { onDelete: 'cascade' }),
		requesterId: text('requester_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		requestNote: text('request_note'),
		status: text('status', { enum: CHAT_REVIEW_STATUSES }).notNull().default('pending'),
		reviewerId: text('reviewer_id').references(() => user.id, { onDelete: 'set null' }),
		comment: text('comment'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		reviewedAt: integer('reviewed_at', { mode: 'timestamp_ms' }),
	},
	(t) => [
		index('chat_review_chatId_idx').on(t.chatId),
		uniqueIndex('chat_review_pending_message_idx')
			.on(t.messageId)
			.where(sql`${t.status} = 'pending'`),
	],
);

export const projectMember = sqliteTable(
	'project_member',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		role: text('role', { enum: USER_ROLES }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.projectId, t.userId] }), index('project_member_userId_idx').on(t.userId)],
);

export const userGroup = sqliteTable(
	'user_group',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		isDefault: integer('is_default', { mode: 'boolean' }).default(false).notNull(),
		configId: text('config_id'),
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
		memberEmails: text('member_emails', { mode: 'json' }).$type<string[]>(),
		featureGrants: text('feature_grants', { mode: 'json' })
			.$type<StoredUserGroupConfig>()
			.notNull()
			.default(DEFAULT_USER_GROUP_CONFIG),
		contextGrants: text('context_grants', { mode: 'json' }).$type<
			| StoredLegacyDatabaseContextAccessV1
			| StoredLegacyDatabaseContextAccessV2
			| StoredDatabaseContextAccess
			| StoredUserGroupContextAccess
		>(),
		ssoMappings: text('sso_mappings', { mode: 'json' }).$type<StoredUserGroupSsoMappings>(),
		columnPolicies: text('column_policies', { mode: 'json' }).$type<StoredUserGroupColumnPolicies>(),
		rowPolicies: text('row_policies', { mode: 'json' }).$type<StoredUserGroupRowPolicies>(),
		llmConfigIds: text('llm_config_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
		llmModelIdsByConfig: text('llm_model_ids_by_config', { mode: 'json' })
			.$type<LlmModelIdsByConfig>()
			.notNull()
			.default({}),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('user_group_projectId_idx').on(t.projectId),
		unique('user_group_project_name_unique').on(t.projectId, t.name),
		unique('user_group_project_config_id_unique').on(t.projectId, t.configId),
		uniqueIndex('user_group_project_default_unique')
			.on(t.projectId)
			.where(sql`${t.isDefault} = 1`),
	],
);

export const userGroupMember = sqliteTable(
	'user_group_member',
	{
		groupId: text('group_id')
			.notNull()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		provider: text('provider').$type<'manual' | SsoGroupProvider>().default('manual').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.groupId, t.userId, t.provider] }),
		index('user_group_member_user_provider_idx').on(t.userId, t.provider),
	],
);

/** An admin previewing the project as a member of these groups; only honoured while the user stays admin. */
export const userGroupImpersonation = sqliteTable(
	'user_group_impersonation',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		groupIds: text('group_ids', { mode: 'json' }).$type<string[]>().notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.projectId] })],
);

export const projectLlmConfig = sqliteTable(
	'project_llm_config',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		provider: text('provider').$type<LlmProvider>().notNull(),
		credentialSource: text('credential_source', { enum: LLM_CREDENTIAL_SOURCES })
			.$type<LlmCredentialSource>()
			.notNull()
			.default('database'),
		apiKey: text('api_key').notNull(),
		credentials: text('credentials', { mode: 'json' }).$type<Record<string, string>>(),
		enabledModels: text('enabled_models', { mode: 'json' }).$type<string[]>().default([]).notNull(),
		customModels: text('custom_models', { mode: 'json' })
			.$type<
				{
					id: string;
					displayName?: string;
					costPerM?: {
						inputNoCache?: number;
						inputCacheRead?: number;
						inputCacheWrite?: number;
						output?: number;
					};
					contextWindow?: number;
				}[]
			>()
			.default([])
			.notNull(),
		modelSettings: text('model_settings', { mode: 'json' }).$type<ModelSettingsMap>().default({}).notNull(),
		baseUrl: text('base_url'),
		disabledAt: integer('disabled_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('project_llm_config_projectId_idx').on(t.projectId),
		uniqueIndex('project_llm_config_project_name')
			.on(t.projectId, t.name)
			.where(sql`${t.disabledAt} IS NULL`),
	],
);

/** Credentials a project saved for a decision (System 1) model provider. */
export const projectDecisionConfig = sqliteTable(
	'project_decision_config',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		provider: text('provider').$type<DecisionProvider>().notNull(),
		apiKey: sqliteEncryptedText('api_key'),
		credentials: text('credentials', { mode: 'json' }).$type<Record<string, string>>(),
		baseUrl: text('base_url'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [unique('project_decision_config_project_provider').on(t.projectId, t.provider)],
);

export const projectProviderBudget = sqliteTable(
	'project_provider_budget',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		provider: text('provider').$type<LlmProvider>().notNull(),
		limitUsd: integer('limit_usd').notNull(),
		perUserLimitUsd: integer('per_user_limit_usd'),
		period: text('period', { enum: BUDGET_PERIODS }).notNull(),
		currentPeriodStart: integer('current_period_start', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		notifiedAt: integer('notified_at', { mode: 'timestamp_ms' }),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('project_provider_budget_projectId_idx').on(t.projectId),
		unique('project_provider_budget_project_provider').on(t.projectId, t.provider),
		check('budget_period_valid', sql.raw(`period IN (${BUDGET_PERIODS.map((p) => `'${p}'`).join(', ')})`)),
	],
);

export const projectMemberBudgetSettings = sqliteTable(
	'project_member_budget_settings',
	{
		projectId: text('project_id')
			.primaryKey()
			.references(() => project.id, { onDelete: 'cascade' }),
		period: text('period', { enum: MEMBER_BUDGET_PERIODS }).notNull(),
		defaultLimitUsd: integer('default_limit_usd').default(0).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	() => [
		check(
			'member_budget_period_valid',
			sql.raw(`period IN (${MEMBER_BUDGET_PERIODS.map((p) => `'${p}'`).join(', ')})`),
		),
	],
);

export const projectMemberBudget = sqliteTable(
	'project_member_budget',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		limitUsd: integer('limit_usd').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.projectId, t.userId] }), index('project_member_budget_userId_idx').on(t.userId)],
);

export const projectGroupBudget = sqliteTable(
	'project_group_budget',
	{
		groupId: text('group_id')
			.primaryKey()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		limitUsd: integer('limit_usd').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('project_group_budget_projectId_idx').on(t.projectId)],
);

export const projectGroupSharedBudget = sqliteTable(
	'project_group_shared_budget',
	{
		groupId: text('group_id')
			.primaryKey()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		limitUsd: integer('limit_usd').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('project_group_shared_budget_projectId_idx').on(t.projectId)],
);

export const budgetNotification = sqliteTable(
	'budget_notification',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		provider: text('provider').$type<LlmProvider>().notNull(),
		scope: text('scope').notNull(),
		periodStart: integer('period_start', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('budget_notification_projectId_idx').on(t.projectId),
		unique('budget_notification_project_provider_scope_period').on(t.projectId, t.provider, t.scope, t.periodStart),
	],
);

export const memberBudgetNotification = sqliteTable(
	'member_budget_notification',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		periodStart: integer('period_start', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [unique('member_budget_notification_project_user_period').on(t.projectId, t.userId, t.periodStart)],
);

export const groupBudgetNotification = sqliteTable(
	'group_budget_notification',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		groupId: text('group_id')
			.notNull()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		periodStart: integer('period_start', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [unique('group_budget_notification_group_user_period').on(t.groupId, t.userId, t.periodStart)],
);

export const sharedChat = sqliteTable(
	'shared_chat',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		chatId: text('chat_id')
			.notNull()
			.references(() => chat.id, { onDelete: 'cascade' }),
		visibility: text('visibility', { enum: SHARE_VISIBILITY }).default('project').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [unique('shared_chat_chatId_unique').on(t.chatId)],
);

export const sharedChatAccess = sqliteTable(
	'shared_chat_access',
	{
		sharedChatId: text('shared_chat_id')
			.notNull()
			.references(() => sharedChat.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
	},
	(t) => [primaryKey({ columns: [t.sharedChatId, t.userId] })],
);

export const sharedChatGroupAccess = sqliteTable(
	'shared_chat_group_access',
	{
		sharedChatId: text('shared_chat_id')
			.notNull()
			.references(() => sharedChat.id, { onDelete: 'cascade' }),
		groupId: text('group_id')
			.notNull()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
	},
	(t) => [
		primaryKey({ columns: [t.sharedChatId, t.groupId] }),
		index('shared_chat_group_access_groupId_idx').on(t.groupId),
	],
);

export const sharedStory = sqliteTable(
	'shared_story',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		visibility: text('visibility', { enum: SHARE_VISIBILITY }).default('project').notNull(),
		projectRole: text('project_role', { enum: SHARE_ROLES }).default('viewer').notNull(),
		rowSecurityBypass: text('row_security_bypass', { enum: ROW_SECURITY_BYPASS_STATUSES }),
		isPinned: integer('is_pinned', { mode: 'boolean' }).default(false).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('shared_story_projectId_idx').on(t.projectId),
		index('shared_story_storyId_idx').on(t.storyId),
		uniqueIndex('shared_story_project_story_unique').on(t.projectId, t.storyId),
	],
);

export const sharedStoryAccess = sqliteTable(
	'shared_story_access',
	{
		sharedStoryId: text('shared_story_id')
			.notNull()
			.references(() => sharedStory.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		role: text('role', { enum: SHARE_ROLES }).default('viewer').notNull(),
	},
	(t) => [primaryKey({ columns: [t.sharedStoryId, t.userId] })],
);

export const sharedStoryGroupAccess = sqliteTable(
	'shared_story_group_access',
	{
		sharedStoryId: text('shared_story_id')
			.notNull()
			.references(() => sharedStory.id, { onDelete: 'cascade' }),
		groupId: text('group_id')
			.notNull()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
		role: text('role', { enum: SHARE_ROLES }).default('viewer').notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.sharedStoryId, t.groupId] }),
		index('shared_story_group_access_groupId_idx').on(t.groupId),
	],
);

export const sharedStoryGuest = sqliteTable(
	'shared_story_guest',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		sharedStoryId: text('shared_story_id')
			.notNull()
			.references(() => sharedStory.id, { onDelete: 'cascade' }),
		email: text('email').notNull(),
		invitedByUserId: text('invited_by_user_id').references(() => user.id, { onDelete: 'set null' }),
		revokedAt: integer('revoked_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [uniqueIndex('shared_story_guest_share_email_unique').on(t.sharedStoryId, t.email)],
);

export const sharedStoryGuestChallenge = sqliteTable('shared_story_guest_challenge', {
	guestId: text('guest_id')
		.primaryKey()
		.references(() => sharedStoryGuest.id, { onDelete: 'cascade' }),
	codeHash: text('code_hash').notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
	attemptCount: integer('attempt_count').default(0).notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const storyPublicLink = sqliteTable('story_public_link', {
	storyId: text('story_id')
		.primaryKey()
		.references(() => story.id, { onDelete: 'cascade' }),
	projectId: text('project_id')
		.notNull()
		.references(() => project.id, { onDelete: 'cascade' }),
	token: text('token').notNull().unique(),
	createdByUserId: text('created_by_user_id').references(() => user.id, { onDelete: 'set null' }),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const projectSavedPrompt = sqliteTable(
	'project_saved_prompt',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		title: text('title').notNull(),
		prompt: text('prompt').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('project_saved_prompt_projectId_idx').on(t.projectId)],
);

export const automation = sqliteTable(
	'automation',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		scheduledJobId: text('scheduled_job_id').references(() => scheduledJob.id, { onDelete: 'set null' }),
		title: text('title').notNull(),
		prompt: text('prompt').notNull(),
		scheduleDescription: text('schedule_description'),
		timezone: text('timezone'),
		modelProvider: text('model_provider').$type<LlmProvider>(),
		modelId: text('model_id'),
		llmConfigId: text('llm_config_id'),
		mcpEnabled: integer('mcp_enabled', { mode: 'boolean' }).default(true).notNull(),
		mcpServers: text('mcp_servers', { mode: 'json' }).$type<string[]>(),
		integrations: text('integrations', { mode: 'json' }).$type<AutomationIntegrationConfig>().notNull().default({}),
		webhookEnabled: integer('webhook_enabled', { mode: 'boolean' }).default(false).notNull(),
		eventTriggers: text('event_triggers', { mode: 'json' }).$type<AutomationEventTriggers>().notNull().default({}),
		paused: integer('paused', { mode: 'boolean' }).default(false).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('automation_projectId_idx').on(t.projectId),
		index('automation_userId_idx').on(t.userId),
		index('automation_scheduledJobId_idx').on(t.scheduledJobId),
	],
);

/** Who an automation is shared with: a person, a group, or the whole project when both are null. */
export const automationShare = sqliteTable(
	'automation_share',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		automationId: text('automation_id')
			.notNull()
			.references(() => automation.id, { onDelete: 'cascade' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		groupId: text('group_id').references(() => userGroup.id, { onDelete: 'cascade' }),
		role: text('role', { enum: SHARE_ROLES }).default('viewer').notNull(),
	},
	(t) => [
		index('automation_share_automationId_idx').on(t.automationId),
		index('automation_share_userId_idx').on(t.userId),
		index('automation_share_groupId_idx').on(t.groupId),
	],
);

export const automationRun = sqliteTable(
	'automation_run',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		automationId: text('automation_id')
			.notNull()
			.references(() => automation.id, { onDelete: 'cascade' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		status: text('status', { enum: AUTOMATION_RUN_STATUSES }).notNull().default('running'),
		trigger: text('trigger', { enum: AUTOMATION_RUN_TRIGGERS }),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
		errorMessage: text('error_message'),
		llmConfigId: text('llm_config_id'),
		readAt: integer('read_at', { mode: 'timestamp_ms' }),
		integrationResults: text('integration_results', { mode: 'json' })
			.$type<AutomationIntegrationResult[]>()
			.notNull()
			.default([]),
	},
	(t) => [
		index('automation_run_automationId_idx').on(t.automationId),
		index('automation_run_chatId_idx').on(t.chatId),
		index('automation_run_status_idx').on(t.status),
	],
);

export const contextRecommendationRun = sqliteTable(
	'context_recommendation_run',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		trigger: text('trigger', { enum: CONTEXT_RECOMMENDATION_RUN_TRIGGERS }).notNull().default('schedule'),
		status: text('status', { enum: CONTEXT_RECOMMENDATION_RUN_STATUSES }).notNull().default('running'),
		windowStart: integer('window_start', { mode: 'timestamp_ms' }),
		windowEnd: integer('window_end', { mode: 'timestamp_ms' }),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
		errorMessage: text('error_message'),
		llmProvider: text('llm_provider').$type<LlmProvider>(),
		llmModelId: text('llm_model_id'),
		llmConfigId: text('llm_config_id'),
		inputTotalTokens: integer('input_total_tokens'),
		outputTotalTokens: integer('output_total_tokens'),
		totalTokens: integer('total_tokens'),
	},
	(t) => [
		index('context_recommendation_run_projectId_idx').on(t.projectId),
		index('context_recommendation_run_chatId_idx').on(t.chatId),
		index('context_recommendation_run_status_idx').on(t.status),
		unique('context_recommendation_run_id_project_unique').on(t.id, t.projectId),
	],
);

export const contextRecommendationConfig = sqliteTable('context_recommendation_config', {
	projectId: text('project_id')
		.primaryKey()
		.references(() => project.id, { onDelete: 'cascade' }),
	frequency: text('frequency', { enum: CONTEXT_RECOMMENDATION_FREQUENCIES }),
	customSystemPromptInstructions: text('custom_system_prompt_instructions'),
	repoFullName: text('repo_full_name'),
	repoProvider: text('repo_provider').$type<RepoProvider>(),
	encryptedGithubAccessToken: text('encrypted_github_access_token'),
	autoCreatePrs: integer('auto_create_prs', { mode: 'boolean' }),
	maxAutoPrsPerRun: integer('max_auto_prs_per_run'),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const contextBranchOwnership = sqliteTable(
	'context_branch_ownership',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		branch: text('branch').notNull(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		reviewRequestUrl: text('review_request_url'),
		reviewRequestKind: text('review_request_kind', { enum: ['created', 'link'] }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		unique('context_branch_ownership_project_branch_unique').on(t.projectId, t.branch),
		index('context_branch_ownership_userId_idx').on(t.userId),
	],
);

export const contextRecommendation = sqliteTable(
	'context_recommendation',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		runId: text('run_id').notNull(),
		fingerprint: text('fingerprint').notNull(),
		suggestedFile: text('suggested_file').notNull(),
		subjectKey: text('subject_key').notNull(),
		status: text('status', { enum: CONTEXT_RECOMMENDATION_STATUSES }).notNull().default('open'),
		impactScore: integer('impact_score').notNull().default(0),
		impact: text('impact', { mode: 'json' }).$type<RecommendationImpact>(),
		insights: text('insights', { mode: 'json' }).$type<RecommendationInsight[]>().notNull().default([]),
		title: text('title').notNull(),
		summary: text('summary').notNull(),
		suggestedAction: text('suggested_action').notNull(),
		fixKind: text('fix_kind', { enum: CONTEXT_RECOMMENDATION_FIX_KINDS }),
		fixTarget: text('fix_target', { enum: CONTEXT_RECOMMENDATION_FIX_TARGETS }),
		category: text('category', { enum: CONTEXT_RECOMMENDATION_CATEGORIES }),
		rootCause: text('root_cause'),
		rootCauseKind: text('root_cause_kind', { enum: CONTEXT_RECOMMENDATION_ROOT_CAUSE_KINDS }),
		proposedEdits: text('proposed_edits', { mode: 'json' }).$type<ProposedEdit[]>(),
		fixGuidance: text('fix_guidance'),
		fixPrompt: text('fix_prompt'),
		prUrl: text('pr_url'),
		prBranch: text('pr_branch'),
		prCreatedAt: integer('pr_created_at', { mode: 'timestamp_ms' }),
		llmProvider: text('llm_provider').$type<LlmProvider>(),
		llmModelId: text('llm_model_id'),
		firstSeenAt: integer('first_seen_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		lastSeenAt: integer('last_seen_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		occurrenceCount: integer('occurrence_count').notNull().default(1),
		statusChangedAt: integer('status_changed_at', { mode: 'timestamp_ms' }),
		statusChangedBy: text('status_changed_by').references(() => user.id, { onDelete: 'set null' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		uniqueIndex('context_recommendation_project_fingerprint_unique').on(t.projectId, t.fingerprint),
		index('context_recommendation_projectId_status_idx').on(t.projectId, t.status),
		index('context_recommendation_runId_idx').on(t.runId),
		// run_id is a soft link to the run that last touched this rec; recommendations
		// outlive runs, so a still-referenced run cannot be deleted (no cascade).
		foreignKey({
			columns: [t.runId, t.projectId],
			foreignColumns: [contextRecommendationRun.id, contextRecommendationRun.projectId],
			name: 'context_recommendation_run_fk',
		}),
	],
);

export const contextRecommendationLinkedFeedback = sqliteTable(
	'context_recommendation_linked_feedback',
	{
		recommendationId: text('recommendation_id')
			.notNull()
			.references(() => contextRecommendation.id, { onDelete: 'cascade' }),
		messageId: text('message_id')
			.notNull()
			.references(() => chatMessage.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.recommendationId, t.messageId] }),
		index('context_recommendation_linked_feedback_message_id_idx').on(t.messageId),
	],
);

export const testRun = sqliteTable(
	'test_run',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		triggeredByUserId: text('triggered_by_user_id').references(() => user.id, { onDelete: 'set null' }),
		trigger: text('trigger', { enum: TEST_RUN_TRIGGERS }).notNull().default('manual'),
		status: text('status', { enum: TEST_RUN_STATUSES }).notNull().default('queued'),
		contextRef: text('context_ref'),
		contextCommit: text('context_commit'),
		contextChanges: text('context_changes', { mode: 'json' }).$type<TestContextChange[]>(),
		models: text('models', { mode: 'json' }).$type<TestRunModels>().notNull(),
		attempts: integer('attempts').notNull().default(1),
		threads: integer('threads').notNull().default(1),
		plan: text('plan', { mode: 'json' }).$type<StoredTestRunPlan>(),
		/** How many times the run was queued again after the process executing it stopped. */
		resumeCount: integer('resume_count').notNull().default(0),
		selection: text('selection', { mode: 'json' }).$type<string[]>(),
		totalAttempts: integer('total_attempts').notNull().default(0),
		completedAttempts: integer('completed_attempts').notNull().default(0),
		passedAttempts: integer('passed_attempts').notNull().default(0),
		totalTokens: integer('total_tokens').notNull().default(0),
		totalCost: real('total_cost'),
		errorMessage: text('error_message'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		startedAt: integer('started_at', { mode: 'timestamp_ms' }),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
		/** Refreshed by the process executing the run, so other processes can tell a run left behind by a restart. */
		heartbeatAt: integer('heartbeat_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('test_run_projectId_idx').on(t.projectId), index('test_run_status_idx').on(t.status)],
);

export const testRunResult = sqliteTable(
	'test_run_result',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		runId: text('run_id')
			.notNull()
			.references(() => testRun.id, { onDelete: 'cascade' }),
		testPath: text('test_path').notNull(),
		testName: text('test_name').notNull(),
		testHash: text('test_hash').notNull(),
		tags: text('tags', { mode: 'json' }).$type<string[]>().notNull().default([]),
		llmProvider: text('llm_provider').$type<LlmProvider>().notNull(),
		llmModelId: text('llm_model_id').notNull(),
		llmConfigId: text('llm_config_id'),
		/** Null when the model ran at the reasoning effort configured for it. */
		reasoningEffort: text('reasoning_effort').$type<ActiveEffort>(),
		contextVariant: text('context_variant', { enum: TEST_CONTEXT_VARIANTS }).notNull().default('production'),
		attempt: integer('attempt').notNull(),
		passed: integer('passed', { mode: 'boolean' }).notNull(),
		message: text('message').notNull(),
		errorMessage: text('error_message'),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		totalTokens: integer('total_tokens'),
		totalCost: real('total_cost'),
		durationMs: integer('duration_ms'),
		toolCallCount: integer('tool_call_count'),
		details: text('details', { mode: 'json' }).$type<TestRunResultDetails>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('test_run_result_runId_idx').on(t.runId),
		index('test_run_result_chatId_idx').on(t.chatId),
		index('test_run_result_testPath_idx').on(t.testPath),
	],
);

/** File Explorer edits of a project without a context repository, kept per user until they are published. */
export const contextDraftFile = sqliteTable(
	'context_draft_file',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		path: text('path').notNull(),
		content: text('content').notNull(),
		/** Hash of the production file the draft started from, null when the draft adds the file. */
		baseHash: text('base_hash'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [uniqueIndex('context_draft_file_project_user_path_idx').on(t.projectId, t.userId, t.path)],
);

export const story = sqliteTable(
	'story',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'cascade' }),
		projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		slug: text('slug').notNull(),
		title: text('title').notNull(),
		format: text('format', { enum: STORY_FORMATS }).default('classic').notNull(),
		isLive: integer('is_live', { mode: 'boolean' }).default(false).notNull(),
		isLiveTextDynamic: integer('is_live_text_dynamic', { mode: 'boolean' }).default(true).notNull(),
		cacheSchedule: text('cache_schedule'),
		cacheScheduleDescription: text('cache_schedule_description'),
		/** Null keeps the default limit; going over it sends the owner a story_health alert once a day. */
		dailyCostLimitUsd: real('daily_cost_limit_usd'),
		autoFixRefreshFailures: integer('auto_fix_refresh_failures', { mode: 'boolean' }).default(false).notNull(),
		/** One automatic fix per failure streak: none until a refresh succeeds after this. */
		autoFixAttemptedAt: integer('auto_fix_attempted_at', { mode: 'timestamp_ms' }),
		scheduledJobId: text('scheduled_job_id').references(() => scheduledJob.id, { onDelete: 'set null' }),
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
		certifiedAt: integer('certified_at', { mode: 'timestamp_ms' }),
		certifiedBy: text('certified_by').references(() => user.id, { onDelete: 'set null' }),
		transferredFromChatId: text('transferred_from_chat_id'),
		transferredFromSlug: text('transferred_from_slug'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		unique('story_chat_slug_unique').on(t.chatId, t.slug),
		uniqueIndex('story_standalone_slug_unique')
			.on(t.projectId, t.userId, t.slug)
			.where(sql`chat_id IS NULL`),
		check('story_owner_required', sql`chat_id IS NOT NULL OR (project_id IS NOT NULL AND user_id IS NOT NULL)`),
		index('story_chatId_idx').on(t.chatId),
		index('story_projectId_idx').on(t.projectId),
		index('story_userId_idx').on(t.userId),
		index('story_scheduledJobId_idx').on(t.scheduledJobId),
		index('story_transferredFrom_idx').on(t.transferredFromChatId, t.transferredFromSlug),
	],
);

export const storyVersion = sqliteTable(
	'story_version',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		version: integer('version').notNull(),
		code: text('code').notNull(),
		action: text('action', { enum: STORY_ACTIONS }).notNull(),
		source: text('source', { enum: STORY_SOURCES }).notNull(),
		origin: text('origin', { enum: STORY_VERSION_ORIGINS }),
		authorId: text('author_id').references(() => user.id, { onDelete: 'set null' }),
		sourceChatId: text('source_chat_id').references(() => chat.id, { onDelete: 'set null' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('story_version_storyId_idx').on(t.storyId),
		unique('story_version_story_version_unique').on(t.storyId, t.version),
	],
);

export const storyBundle = sqliteTable('story_bundle', {
	storyVersionId: text('story_version_id')
		.primaryKey()
		.references(() => storyVersion.id, { onDelete: 'cascade' }),
	kind: text('kind', { enum: STORY_APP_KINDS }).notNull(),
	bundle: text('bundle'),
	pageShell: text('page_shell'),
	bundleError: text('bundle_error'),
	thumbnail: text('thumbnail'),
	thumbnailTheme: text('thumbnail_theme'),
	builtAt: integer('built_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const storyFileBlob = sqliteTable('story_file_blob', {
	contentHash: text('content_hash').primaryKey(),
	content: text('content').notNull(),
	size: integer('size').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const storyFile = sqliteTable(
	'story_file',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		storyVersionId: text('story_version_id')
			.notNull()
			.references(() => storyVersion.id, { onDelete: 'cascade' }),
		path: text('path').notNull(),
		contentHash: text('content_hash')
			.notNull()
			.references(() => storyFileBlob.contentHash),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('story_file_storyVersionId_idx').on(t.storyVersionId),
		unique('story_file_version_path_unique').on(t.storyVersionId, t.path),
	],
);

export const storyDraftFile = sqliteTable(
	'story_draft_file',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		path: text('path').notNull(),
		content: text('content').notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('story_draft_file_storyId_idx').on(t.storyId),
		unique('story_draft_file_story_path_unique').on(t.storyId, t.path),
	],
);

export const storyEditLock = sqliteTable(
	'story_edit_lock',
	{
		storyId: text('story_id')
			.primaryKey()
			.references(() => story.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'cascade' }),
		sessionId: text('session_id'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		acquiredAt: integer('acquired_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('story_edit_lock_userId_idx').on(t.userId), index('story_edit_lock_chatId_idx').on(t.chatId)],
);

export const mcpQueryData = sqliteTable(
	'mcp_query_data',
	{
		queryId: text('query_id').primaryKey(),
		callLogId: text('call_log_id'),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		sourceChatId: text('source_chat_id'),
		columns: text('columns', { mode: 'json' }).$type<string[]>().notNull(),
		data: text('data', { mode: 'json' }).$type<Record<string, unknown>[]>().notNull(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('mcp_query_data_project_id_idx').on(t.projectId),
		index('mcp_query_data_callLogId_idx').on(t.callLogId),
	],
);

export const mcpChartEmbed = sqliteTable(
	'mcp_chart_embed',
	{
		chartEmbedId: text('chart_embed_id').primaryKey(),
		queryId: text('query_id')
			.notNull()
			.references(() => mcpQueryData.queryId, { onDelete: 'cascade' }),
		chartConfig: text('chart_config', { mode: 'json' }).$type<McpChartEmbedStoredConfig>().notNull(),
		sourceChatId: text('source_chat_id'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('mcp_chart_embed_query_id_idx').on(t.queryId)],
);

export const mcpMapEmbed = sqliteTable(
	'mcp_map_embed',
	{
		mapEmbedId: text('map_embed_id').primaryKey(),
		queryId: text('query_id')
			.notNull()
			.references(() => mcpQueryData.queryId, { onDelete: 'cascade' }),
		mapConfig: text('map_config', { mode: 'json' }).$type<McpMapEmbedStoredConfig>().notNull(),
		sourceChatId: text('source_chat_id'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('mcp_map_embed_query_id_idx').on(t.queryId)],
);

export const storyDataCache = sqliteTable('story_data_cache', {
	storyId: text('story_id')
		.notNull()
		.references(() => story.id, { onDelete: 'cascade' })
		.primaryKey(),
	queryData: text('query_data', { mode: 'json' })
		.$type<Record<string, { data: unknown[]; columns: string[] }>>()
		.notNull(),
	querySources: text('query_sources', { mode: 'json' }).$type<StoryQuerySources>(),
	analysisResults: text('analysis_results', { mode: 'json' }).$type<Record<string, string>>(),
	cachedAt: integer('cached_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const storyQuery = sqliteTable(
	'story_query',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		queryId: text('query_id').notNull(),
		sqlQuery: text('sql_query').notNull(),
		databaseId: text('database_id'),
		dialect: text('dialect'),
		adminMode: integer('admin_mode', { mode: 'boolean' }).default(false).notNull(),
		semanticQuery: text('semantic_query', { mode: 'json' }).$type<executeSemanticQuery.SemanticQuery>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => /* @__PURE__ */ new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.storyId, t.queryId] })],
);

/** Chat images a custom story shows: whoever can open the story reads these, and no other chat image. */
export const storyImage = sqliteTable(
	'story_image',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		imageId: text('image_id')
			.notNull()
			.references(() => messageImage.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.storyId, t.imageId] })],
);

export const storyViewerDataCache = sqliteTable(
	'story_viewer_data_cache',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		storyVersionId: text('story_version_id')
			.notNull()
			.references(() => storyVersion.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		permissionRevision: text('permission_revision').notNull(),
		queryData: text('query_data', { mode: 'json' })
			.$type<Record<string, { data: unknown[]; columns: string[] }>>()
			.notNull(),
		code: text('code').notNull(),
		analysisResults: text('analysis_results', { mode: 'json' }).$type<Record<string, string>>(),
		cachedAt: integer('cached_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('story_viewer_data_cache_story_id_idx').on(t.storyId),
		index('story_viewer_data_cache_user_id_idx').on(t.userId),
		primaryKey({ columns: [t.storyVersionId, t.userId] }),
	],
);

export const storyFilterOptionsCache = sqliteTable(
	'story_filter_options_cache',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		cacheKey: text('cache_key').notNull(),
		options: text('options', { mode: 'json' }).$type<string[]>().notNull(),
		isComplete: integer('is_complete', { mode: 'boolean' }).notNull(),
		cachedAt: integer('cached_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.storyId, t.cacheKey] })],
);

export const storyAppState = sqliteTable(
	'story_app_state',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		scope: text('scope', { enum: STORY_STATE_SCOPES }).notNull(),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		key: text('key').notNull(),
		value: text('value', { mode: 'json' }).$type<unknown>().notNull(),
		updatedBy: text('updated_by').references(() => user.id, { onDelete: 'set null' }),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		index('story_app_state_storyId_idx').on(t.storyId),
		uniqueIndex('story_app_state_project_key_unique')
			.on(t.storyId, t.key)
			.where(sql`scope = 'project'`),
		uniqueIndex('story_app_state_user_key_unique')
			.on(t.storyId, t.userId, t.key)
			.where(sql`scope = 'user'`),
		check('story_app_state_user_scope', sql`(scope = 'user') = (user_id IS NOT NULL)`),
	],
);

export const ACTIVITY_TYPES = [
	'context.pulled',
	'story.refreshed',
	'story.delivered',
	'story.shared',
	'story.pinned',
	'story.public_link_enabled',
	'story.public_link_disabled',
	'chat.shared',
	'chat.pinned',
	'user_group.config_applied',
	'user_group.config_failed',
	'project.synced',
	'user_group.impersonation_started',
	'user_group.impersonation_stopped',
] as const;

export const ACTIVITY_STATUSES = ['running', 'completed', 'failed', 'cancelled'] as const;

export const ACTIVITY_TRIGGERS = ['schedule', 'manual', 'system'] as const;

export const activity = sqliteTable(
	'activity',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
		type: text('type', { enum: ACTIVITY_TYPES }).notNull(),
		status: text('status', { enum: ACTIVITY_STATUSES }).notNull().default('completed'),
		trigger: text('trigger', { enum: ACTIVITY_TRIGGERS }).notNull().default('system'),
		storyId: text('story_id').references(() => story.id, { onDelete: 'set null' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		sharedStoryId: text('shared_story_id').references(() => sharedStory.id, { onDelete: 'set null' }),
		sharedChatId: text('shared_chat_id').references(() => sharedChat.id, { onDelete: 'set null' }),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
		errorMessage: text('error_message'),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' }),
	},
	(t) => [
		index('activity_projectId_idx').on(t.projectId),
		index('activity_userId_idx').on(t.userId),
		index('activity_type_idx').on(t.type),
		index('activity_storyId_idx').on(t.storyId),
		index('activity_chatId_idx').on(t.chatId),
		index('activity_sharedStoryId_idx').on(t.sharedStoryId),
		index('activity_sharedChatId_idx').on(t.sharedChatId),
		index('activity_startedAt_idx').on(t.startedAt),
	],
);

export const notification = sqliteTable(
	'notification',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		category: text('category', { enum: NOTIFICATION_CATEGORIES }).notNull(),
		title: text('title').notNull(),
		body: text('body'),
		linkUrl: text('link_url'),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
		readAt: integer('read_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('notification_user_read_idx').on(t.userId, t.readAt),
		index('notification_user_project_read_idx').on(t.userId, t.projectId, t.readAt),
		index('notification_project_category_idx').on(t.projectId, t.category),
		index('notification_createdAt_idx').on(t.createdAt),
	],
);

export const notificationUnsubscribe = sqliteTable(
	'notification_unsubscribe',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		scope: text('scope').notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.scope] }),
		index('notification_unsubscribe_userId_idx').on(t.userId),
		index('notification_unsubscribe_scope_idx').on(t.scope),
	],
);

export const storyDelivery = sqliteTable('story_delivery', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	storyId: text('story_id')
		.notNull()
		.references(() => story.id, { onDelete: 'cascade' })
		.unique(),
	projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(false),
	cron: text('cron'),
	scheduleDescription: text('schedule_description'),
	channels: text('channels', { mode: 'json' }).$type<NotificationChannel[]>().notNull(),
	recipientMode: text('recipient_mode', { enum: [...RECIPIENT_MODES] })
		.notNull()
		.default('specific'),
	recipientUserIds: text('recipient_user_ids', { mode: 'json' }).$type<string[]>().notNull(),
	recipientGroupIds: text('recipient_group_ids', { mode: 'json' }).$type<string[]>().notNull().default([]),
	scheduledJobId: text('scheduled_job_id').references(() => scheduledJob.id, { onDelete: 'set null' }),
	createdBy: text('created_by').references(() => user.id, { onDelete: 'set null' }),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const memories = sqliteTable(
	'memories',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		content: text('content').notNull(),
		category: text('category', { enum: MEMORY_CATEGORIES }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		supersededBy: text('superseded_by'),
	},
	(t) => [
		index('memories_userId_idx').on(t.userId),
		index('memories_chatId_idx').on(t.chatId),
		index('memories_supersededBy_idx').on(t.supersededBy),
	],
);

export const userSkill = sqliteTable(
	'user_skill',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		description: text('description').notNull().default(''),
		body: text('body').notNull(),
		shareStatus: text('share_status', { enum: USER_SKILL_SHARE_STATUSES }).notNull().default('private'),
		shareNote: text('share_note'),
		shareRequestedAt: integer('share_requested_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		uniqueIndex('user_skill_project_user_name_unique').on(t.projectId, t.userId, t.name),
		index('user_skill_project_share_status_idx').on(t.projectId, t.shareStatus),
	],
);

export const llmInference = sqliteTable(
	'llm_inference',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		storyId: text('story_id').references(() => story.id, { onDelete: 'set null' }),
		activityId: text('activity_id').references(() => activity.id, { onDelete: 'set null' }),
		type: text('type', { enum: LLM_INFERENCE_TYPES }).notNull(),
		llmProvider: text('llm_provider').$type<LlmProvider | DecisionProvider>().notNull(),
		llmModelId: text('llm_model_id').notNull(),
		llmConfigId: text('llm_config_id'),

		// Token usage
		inputTotalTokens: integer('input_total_tokens'),
		inputNoCacheTokens: integer('input_no_cache_tokens'),
		inputCacheReadTokens: integer('input_cache_read_tokens'),
		inputCacheWriteTokens: integer('input_cache_write_tokens'),
		outputTotalTokens: integer('output_total_tokens'),
		outputTextTokens: integer('output_text_tokens'),
		outputReasoningTokens: integer('output_reasoning_tokens'),
		totalTokens: integer('total_tokens'),

		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('llm_inference_projectId_idx').on(t.projectId),
		index('llm_inference_userId_idx').on(t.userId),
		index('llm_inference_type_idx').on(t.type),
		index('llm_inference_createdAt_idx').on(t.createdAt),
		index('llm_inference_story_createdAt_idx').on(t.storyId, t.createdAt),
		index('llm_inference_activityId_idx').on(t.activityId),
	],
);

export const exampleChatAllowance = sqliteTable(
	'example_chat_allowance',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		scope: text('scope', { enum: EXAMPLE_CHAT_ALLOWANCE_SCOPES }).$type<ExampleChatAllowanceScope>().notNull(),
		usedRuns: integer('used_runs').notNull().default(0),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.userId, t.scope] })],
);

export const creditWallet = sqliteTable(
	'credit_wallet',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		orgId: text('org_id').references(() => organization.id, { onDelete: 'set null' }),
		balanceMicroUsd: integer('balance_micro_usd').notNull().default(0),
		ledgerSequence: integer('ledger_sequence').notNull().default(0),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [uniqueIndex('credit_wallet_orgId_idx').on(t.orgId)],
);

export const creditGrantPolicy = sqliteTable('credit_grant_policy', {
	grantType: text('grant_type', { enum: CREDIT_GRANT_TYPES }).$type<CreditGrantType>().primaryKey(),
	amountMicroUsd: integer('amount_micro_usd').notNull(),
	maxGrantsPerOrg: integer('max_grants_per_org'),
	enabled: integer('enabled', { mode: 'boolean' }).notNull().default(true),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const creditGrantCandidate = sqliteTable(
	'credit_grant_candidate',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		grantType: text('grant_type', { enum: CREDIT_GRANT_TYPES })
			.$type<CreditGrantType>()
			.notNull()
			.references(() => creditGrantPolicy.grantType),
		orgId: text('org_id').references(() => organization.id, { onDelete: 'set null' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
		projectId: text('project_id').references(() => project.id, { onDelete: 'set null' }),
		sourceKey: text('source_key').notNull().unique(),
		activatedAt: integer('activated_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('credit_grant_candidate_orgId_grantType_idx').on(t.orgId, t.grantType),
		index('credit_grant_candidate_userId_grantType_idx').on(t.userId, t.grantType),
		index('credit_grant_candidate_projectId_grantType_idx').on(t.projectId, t.grantType),
	],
);

export const managedAiUsage = sqliteTable(
	'managed_ai_usage',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		operationId: text('operation_id').notNull().unique(),
		runId: text('run_id').notNull(),
		walletId: text('wallet_id').references(() => creditWallet.id, { onDelete: 'set null' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
		orgId: text('org_id').references(() => organization.id, { onDelete: 'set null' }),
		projectId: text('project_id').references(() => project.id, { onDelete: 'set null' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'set null' }),
		chatMessageId: text('chat_message_id'),
		category: text('category', { enum: MANAGED_AI_USAGE_CATEGORIES }).$type<ManagedAiUsageCategory>().notNull(),
		llmProvider: text('llm_provider').$type<LlmProvider>().notNull(),
		llmModelId: text('llm_model_id').notNull(),
		isManaged: integer('is_managed', { mode: 'boolean' }).notNull().default(false),
		status: text('status', { enum: MANAGED_AI_USAGE_STATUSES }).$type<ManagedAiUsageStatus>().notNull(),
		finishReason: text('finish_reason'),
		providerRequestId: text('provider_request_id'),
		inputTotalTokens: integer('input_total_tokens'),
		inputNoCacheTokens: integer('input_no_cache_tokens').notNull().default(0),
		inputCacheReadTokens: integer('input_cache_read_tokens').notNull().default(0),
		inputCacheWriteTokens: integer('input_cache_write_tokens').notNull().default(0),
		outputTotalTokens: integer('output_total_tokens').notNull().default(0),
		outputTextTokens: integer('output_text_tokens'),
		outputReasoningTokens: integer('output_reasoning_tokens').notNull().default(0),
		totalTokens: integer('total_tokens'),
		inputNoCacheRateMicroUsdPerMillionTokens: integer('input_no_cache_rate_micro_usd_per_million_tokens'),
		inputCacheReadRateMicroUsdPerMillionTokens: integer('input_cache_read_rate_micro_usd_per_million_tokens'),
		inputCacheWriteRateMicroUsdPerMillionTokens: integer('input_cache_write_rate_micro_usd_per_million_tokens'),
		outputRateMicroUsdPerMillionTokens: integer('output_rate_micro_usd_per_million_tokens'),
		inputNoCacheCostMicroUsd: integer('input_no_cache_cost_micro_usd'),
		inputCacheReadCostMicroUsd: integer('input_cache_read_cost_micro_usd'),
		inputCacheWriteCostMicroUsd: integer('input_cache_write_cost_micro_usd'),
		outputCostMicroUsd: integer('output_cost_micro_usd'),
		upstreamCostMicroUsd: integer('upstream_cost_micro_usd'),
		customerChargeMicroUsd: integer('customer_charge_micro_usd').notNull().default(0),
		costSource: text('cost_source', { enum: MANAGED_AI_USAGE_COST_SOURCES })
			.$type<ManagedAiUsageCostSource>()
			.notNull(),
		startedAt: integer('started_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		completedAt: integer('completed_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('managed_ai_usage_orgId_startedAt_idx').on(t.orgId, t.startedAt, t.id),
		index('managed_ai_usage_userId_startedAt_idx').on(t.userId, t.startedAt, t.id),
		index('managed_ai_usage_userId_runId_idx').on(t.userId, t.runId),
		index('managed_ai_usage_projectId_startedAt_idx').on(t.projectId, t.startedAt, t.id),
		index('managed_ai_usage_chatId_idx').on(t.chatId),
		index('managed_ai_usage_chatMessageId_idx').on(t.chatMessageId),
		index('managed_ai_usage_status_idx').on(t.status),
	],
);

export const creditLedger = sqliteTable(
	'credit_ledger',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		walletId: text('wallet_id').references(() => creditWallet.id, { onDelete: 'set null' }),
		usageId: text('usage_id')
			.unique()
			.references(() => managedAiUsage.id, { onDelete: 'set null' }),
		entryType: text('entry_type', { enum: CREDIT_LEDGER_ENTRY_TYPES }).$type<CreditLedgerEntryType>().notNull(),
		deltaMicroUsd: integer('delta_micro_usd').notNull(),
		balanceAfterMicroUsd: integer('balance_after_micro_usd').notNull(),
		transactionSequence: integer('transaction_sequence').notNull().default(0),
		idempotencyKey: text('idempotency_key').notNull().unique(),
		externalReference: text('external_reference'),
		grantType: text('grant_type', { enum: CREDIT_GRANT_TYPES })
			.$type<CreditGrantType>()
			.references(() => creditGrantPolicy.grantType),
		purchasePaymentIntentId: text('purchase_payment_intent_id'),
		metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('credit_ledger_walletId_createdAt_idx').on(t.walletId, t.createdAt, t.id),
		index('credit_ledger_walletId_grantType_idx').on(t.walletId, t.grantType),
		index('credit_ledger_purchasePaymentIntentId_idx').on(t.purchasePaymentIntentId),
	],
);

export const messageImage = sqliteTable('message_image', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	data: text('data').notNull(),
	mediaType: text('media_type').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const message_part_chart_image = sqliteTable('chart_image', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	toolCallId: text('tool_call_id').notNull().unique(),
	data: text('data').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

export const apiKey = sqliteTable(
	'api_key',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		orgId: text('org_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		keyHash: text('key_hash').notNull().unique(),
		keyPrefix: text('key_prefix').notNull(),
		createdBy: text('created_by')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		lastUsedAt: integer('last_used_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('api_key_orgId_idx').on(t.orgId)],
);

/** A short sign-in to the nao app inside an MCP client: a one-time code first, then a bearer token scoped to one project. */
export const mcpAppSession = sqliteTable(
	'mcp_app_session',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		codeHash: text('code_hash').unique(),
		tokenHash: text('token_hash').unique(),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [index('mcp_app_session_userId_idx').on(t.userId)],
);

export const log = sqliteTable(
	'log',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		level: text('level', { enum: LOG_LEVELS }).notNull(),
		message: text('message').notNull(),
		context: text('context', { mode: 'json' }).$type<Record<string, unknown>>(),
		source: text('source', { enum: LOG_SOURCES }).notNull(),
		projectId: text('project_id').references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('log_createdAt_idx').on(t.createdAt),
		index('log_level_idx').on(t.level),
		index('log_projectId_idx').on(t.projectId),
	],
);

export const scheduledJob = sqliteTable(
	'scheduled_job',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		name: text('name').notNull(),
		payload: text('payload', { mode: 'json' }).$type<Record<string, unknown>>(),
		runAt: integer('run_at', { mode: 'timestamp_ms' }).notNull(),
		cron: text('cron'),
		status: text('status', { enum: ['pending', 'running', 'failed', 'paused'] })
			.notNull()
			.default('pending'),
		attempts: integer('attempts').notNull().default(0),
		maxAttempts: integer('max_attempts').notNull().default(5),
		lastError: text('last_error'),
		lockedAt: integer('locked_at', { mode: 'timestamp_ms' }),
		lockedBy: text('locked_by'),
		uniqueKey: text('unique_key').unique(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('scheduled_job_status_runAt_idx').on(t.status, t.runAt), index('scheduled_job_name_idx').on(t.name)],
);

export const keyedLock = sqliteTable('keyed_lock', {
	key: text('key').primaryKey(),
	owner: text('owner').notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
});

export const mcpCallLog = sqliteTable(
	'mcp_call_log',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		toolName: text('tool_name').notNull(),
		durationMs: integer('duration_ms'),
		success: integer('success', { mode: 'boolean' }).notNull(),
		toolInput: text('tool_input', { mode: 'json' }).$type<unknown>(),
		toolOutput: text('tool_output', { mode: 'json' }).$type<unknown>(),
		calledAt: integer('called_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('mcp_call_log_projectId_idx').on(t.projectId),
		index('mcp_call_log_userId_idx').on(t.userId),
		index('mcp_call_log_calledAt_idx').on(t.calledAt),
	],
);

export const oauthClient = sqliteTable(
	'oauth_client',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		clientId: text('client_id').notNull().unique(),
		clientSecret: text('client_secret'),
		disabled: integer('disabled', { mode: 'boolean' }).default(false),
		skipConsent: integer('skip_consent', { mode: 'boolean' }),
		enableEndSession: integer('enable_end_session', { mode: 'boolean' }),
		subjectType: text('subject_type'),
		scopes: text('scopes', { mode: 'json' }).$type<string[]>(),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		name: text('name'),
		uri: text('uri'),
		icon: text('icon'),
		contacts: text('contacts', { mode: 'json' }).$type<string[]>(),
		tos: text('tos'),
		policy: text('policy'),
		softwareId: text('software_id'),
		softwareVersion: text('software_version'),
		softwareStatement: text('software_statement'),
		redirectUris: text('redirect_uris', { mode: 'json' }).$type<string[]>().notNull(),
		postLogoutRedirectUris: text('post_logout_redirect_uris', { mode: 'json' }).$type<string[]>(),
		tokenEndpointAuthMethod: text('token_endpoint_auth_method'),
		grantTypes: text('grant_types', { mode: 'json' }).$type<string[]>(),
		responseTypes: text('response_types', { mode: 'json' }).$type<string[]>(),
		public: integer('public', { mode: 'boolean' }),
		type: text('type'),
		requirePKCE: integer('require_pkce', { mode: 'boolean' }),
		referenceId: text('reference_id'),
		metadata: text('metadata', { mode: 'json' }).$type<Record<string, unknown>>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('oauth_client_userId_idx').on(t.userId)],
);

export const oauthRefreshToken = sqliteTable(
	'oauth_refresh_token',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		token: text('token').notNull().unique(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClient.clientId, { onDelete: 'cascade' }),
		sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		referenceId: text('reference_id'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		revoked: integer('revoked', { mode: 'timestamp_ms' }),
		authTime: integer('auth_time', { mode: 'timestamp_ms' }),
		scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
	},
	(t) => [
		index('oauth_refresh_token_clientId_idx').on(t.clientId),
		index('oauth_refresh_token_userId_idx').on(t.userId),
		index('oauth_refresh_token_sessionId_idx').on(t.sessionId),
	],
);

export const oauthAccessToken = sqliteTable(
	'oauth_access_token',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		token: text('token').notNull().unique(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClient.clientId, { onDelete: 'cascade' }),
		sessionId: text('session_id').references(() => session.id, { onDelete: 'set null' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		referenceId: text('reference_id'),
		refreshId: text('refresh_id').references(() => oauthRefreshToken.id, { onDelete: 'cascade' }),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
	},
	(t) => [
		index('oauth_access_token_clientId_idx').on(t.clientId),
		index('oauth_access_token_userId_idx').on(t.userId),
		index('oauth_access_token_refreshId_idx').on(t.refreshId),
	],
);

export const oauthConsent = sqliteTable(
	'oauth_consent',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		clientId: text('client_id')
			.notNull()
			.references(() => oauthClient.clientId, { onDelete: 'cascade' }),
		userId: text('user_id').references(() => user.id, { onDelete: 'cascade' }),
		referenceId: text('reference_id'),
		scopes: text('scopes', { mode: 'json' }).$type<string[]>().notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [index('oauth_consent_clientId_idx').on(t.clientId), index('oauth_consent_userId_idx').on(t.userId)],
);

/** OIDC providers of the better-auth SSO plugin, one per cloud organization, written by the backoffice only. */
export const ssoProvider = sqliteTable('sso_provider', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	providerId: text('provider_id').notNull().unique(),
	issuer: text('issuer').notNull(),
	domain: text('domain').notNull(),
	domainVerified: integer('domain_verified', { mode: 'boolean' }).default(false).notNull(),
	oidcConfig: sqliteEncryptedText('oidc_config'),
	samlConfig: text('saml_config'),
	userId: text('user_id').references(() => user.id, { onDelete: 'set null' }),
	organizationId: text('organization_id')
		.notNull()
		.unique()
		.references(() => organization.id, { onDelete: 'cascade' }),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => new Date())
		.notNull(),
});

export const projectStoryTheme = sqliteTable(
	'project_story_theme',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		version: integer('version').notNull(),
		theme: text('theme', { mode: 'json' }).$type<StoryThemePair>(),
		generation: text('generation', { mode: 'json' }).$type<StoryThemeGeneration>(),
		enabled: integer('enabled', { mode: 'boolean' }).default(false).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('project_story_theme_projectId_idx').on(t.projectId),
		unique('project_story_theme_project_version_unique').on(t.projectId, t.version),
	],
);

export const brandingConfig = sqliteTable('branding_config', {
	id: text('id').primaryKey(),
	appName: text('app_name'),
	tabTitle: text('tab_title'),
	logoData: text('logo_data'),
	logoMediaType: text('logo_media_type'),
	faviconData: text('favicon_data'),
	faviconMediaType: text('favicon_media_type'),
	brandColor: text('brand_color'),
	updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.$onUpdate(() => /* @__PURE__ */ new Date())
		.notNull(),
});

export const jwks = sqliteTable('jwks', {
	id: text('id')
		.$defaultFn(() => crypto.randomUUID())
		.primaryKey(),
	publicKey: text('public_key').notNull(),
	privateKey: text('private_key').notNull(),
	createdAt: integer('created_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
	expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
});

export const favorite = sqliteTable(
	'favorite',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		storyId: text('story_id').references(() => story.id, { onDelete: 'cascade' }),
		folderId: text('folder_id').references((): AnySQLiteColumn => storyFolder.id, { onDelete: 'cascade' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		check('favorite_xor_target', sql`(${t.storyId} IS NOT NULL) + (${t.folderId} IS NOT NULL) = 1`),
		unique('favorite_user_id_story_id_unique').on(t.userId, t.storyId),
		unique('favorite_user_id_folder_id_unique').on(t.userId, t.folderId),
		index('favorite_user_id_idx').on(t.userId),
	],
);

export const storyFolder = sqliteTable(
	'story_folder',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		ownerId: text('owner_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		parentId: text('parent_id').references((): AnySQLiteColumn => storyFolder.id, { onDelete: 'set null' }),
		name: text('name').notNull(),
		visibility: text('visibility', { enum: FOLDER_VISIBILITY }).default('public').notNull(),
		systemType: text('system_type', { enum: FOLDER_SYSTEM_TYPE }),
		archivedAt: integer('archived_at', { mode: 'timestamp_ms' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [
		uniqueIndex('story_folder_private_root_unique')
			.on(t.projectId, t.ownerId)
			.where(sql`${t.systemType} = 'private_folder'`),
		index('story_folder_ownerProjectParent_idx').on(t.ownerId, t.projectId, t.parentId),
		index('story_folder_projectId_idx').on(t.projectId),
	],
);

export const storyFolderItem = sqliteTable(
	'story_folder_item',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' })
			.primaryKey(),
		folderId: text('folder_id')
			.notNull()
			.references(() => storyFolder.id, { onDelete: 'cascade' }),
	},
	(t) => [index('story_folder_item_folderId_idx').on(t.folderId)],
);

export const storyFolderGroup = sqliteTable(
	'story_folder_group',
	{
		folderId: text('folder_id')
			.notNull()
			.references(() => storyFolder.id, { onDelete: 'cascade' }),
		groupId: text('group_id')
			.notNull()
			.references(() => userGroup.id, { onDelete: 'cascade' }),
	},
	(t) => [primaryKey({ columns: [t.folderId, t.groupId] }), index('story_folder_group_groupId_idx').on(t.groupId)],
);

export const storyFeedback = sqliteTable(
	'story_feedback',
	{
		storyId: text('story_id')
			.notNull()
			.references(() => story.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		vote: text('vote', { enum: ['up', 'down'] }).notNull(),
		explanation: text('explanation'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.storyId, t.userId] }), index('story_feedback_userId_idx').on(t.userId)],
);

export const analyticsEvent = sqliteTable(
	'analytics_event',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		type: text('type', { enum: ANALYTICS_EVENT_TYPES }).notNull(),
		assetType: text('asset_type', { enum: ANALYTICS_ASSET_TYPES }).notNull(),
		actorUserId: text('actor_user_id').references(() => user.id, { onDelete: 'set null' }),
		chatId: text('chat_id').references(() => chat.id, { onDelete: 'cascade' }),
		storyId: text('story_id').references(() => story.id, { onDelete: 'cascade' }),
		sharedChatId: text('shared_chat_id').references(() => sharedChat.id, { onDelete: 'set null' }),
		sharedStoryId: text('shared_story_id').references(() => sharedStory.id, { onDelete: 'set null' }),
		metadata: text('metadata', { mode: 'json' }).$type<AnalyticsEventMetadata>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		index('analytics_event_projectId_idx').on(t.projectId),
		index('analytics_event_chatId_idx').on(t.chatId),
		index('analytics_event_storyId_idx').on(t.storyId),
		index('analytics_event_sharedChatId_idx').on(t.sharedChatId),
		index('analytics_event_sharedStoryId_idx').on(t.sharedStoryId),
		index('analytics_event_actorUserId_idx').on(t.actorUserId),
		index('analytics_event_type_createdAt_idx').on(t.type, t.createdAt),
		index('analytics_event_project_type_asset_story_idx').on(t.projectId, t.type, t.assetType, t.storyId),
		check(
			'analytics_event_asset_id_required',
			sql`CASE WHEN asset_type = 'chat' THEN chat_id IS NOT NULL WHEN asset_type = 'story' THEN story_id IS NOT NULL ELSE TRUE END`,
		),
	],
);

export const mcpOAuthClient = sqliteTable(
	'mcp_oauth_client',
	{
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		serverName: text('server_name').notNull(),
		clientId: text('client_id').notNull(),
		clientSecret: text('client_secret'),
		clientData: text('client_data'),
		discoveryUserId: text('discovery_user_id').references(() => user.id, { onDelete: 'set null' }),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.projectId, t.serverName] })],
);

export const mcpUserToken = sqliteTable(
	'mcp_user_token',
	{
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		serverName: text('server_name').notNull(),
		accessToken: text('access_token'),
		refreshToken: text('refresh_token'),
		expiresAt: integer('expires_at', { mode: 'timestamp_ms' }),
		scope: text('scope'),
		codeVerifier: text('code_verifier'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [
		primaryKey({ columns: [t.userId, t.projectId, t.serverName] }),
		index('mcp_user_token_project_server_idx').on(t.projectId, t.serverName),
	],
);

export const sandboxSecret = sqliteTable(
	'sandbox_secret',
	{
		id: text('id')
			.$defaultFn(() => crypto.randomUUID())
			.primaryKey(),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		projectId: text('project_id')
			.notNull()
			.references(() => project.id, { onDelete: 'cascade' }),
		name: text('name').notNull(),
		encryptedValue: text('encrypted_value').notNull(),
		description: text('description'),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
		updatedAt: integer('updated_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.$onUpdate(() => new Date())
			.notNull(),
	},
	(t) => [uniqueIndex('sandbox_secret_user_project_name_idx').on(t.userId, t.projectId, t.name)],
);

/** The web agent run of a chat, so a reader on another instance can find the instance running it. */
export const agentStreamRun = sqliteTable('agent_stream_run', {
	chatId: text('chat_id')
		.primaryKey()
		.references(() => chat.id, { onDelete: 'cascade' }),
	streamId: text('stream_id').notNull(),
	heartbeatAt: integer('heartbeat_at', { mode: 'timestamp_ms' })
		.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
		.notNull(),
});

/** Chunks of an agent run relayed for readers on other instances, kept only while they read them. */
export const agentStreamChunk = sqliteTable(
	'agent_stream_chunk',
	{
		streamId: text('stream_id').notNull(),
		seq: integer('seq').notNull(),
		chunks: text('chunks', { mode: 'json' }).$type<unknown[]>().notNull(),
		isFinal: integer('is_final', { mode: 'boolean' }).default(false).notNull(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.streamId, t.seq] }), index('agent_stream_chunk_createdAt_idx').on(t.createdAt)],
);

/** Each member's Wrapped, frozen the first time they open it so their numbers never move afterwards. */
export const wrappedDeck = sqliteTable(
	'wrapped_deck',
	{
		orgId: text('org_id')
			.notNull()
			.references(() => organization.id, { onDelete: 'cascade' }),
		userId: text('user_id')
			.notNull()
			.references(() => user.id, { onDelete: 'cascade' }),
		year: integer('year').notNull(),
		/** The deck counts activity up to this date, excluded: the end of the last full month when it was opened. */
		windowEnd: integer('window_end', { mode: 'timestamp_ms' }).notNull(),
		deck: text('deck', { mode: 'json' }).$type<WrappedDeck>().notNull(),
		/** Written once, when the member first opens their own Wrapped. */
		summary: text('summary', { mode: 'json' }).$type<WrappedSummary>(),
		createdAt: integer('created_at', { mode: 'timestamp_ms' })
			.default(sql`(cast(unixepoch('subsecond') * 1000 as integer))`)
			.notNull(),
	},
	(t) => [primaryKey({ columns: [t.orgId, t.userId, t.year] })],
);
