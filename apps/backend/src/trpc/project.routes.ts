import { BACKGROUND_MODEL_CATEGORIES, type CustomBoundarySet } from '@nao/shared';
import { DATE_FORMAT_PRESETS } from '@nao/shared/date';
import {
	MAX_READABLE_SOURCES,
	MAX_SOURCE_LENGTH,
	normalizeReadableSource,
	READABLE_SOURCE_FORMAT_MESSAGE,
} from '@nao/shared/readable-source';
import {
	SQL_QUERY_TAG_POSITIONS,
	SQL_QUERY_TAG_TEMPLATE_MAX_LENGTH,
	type SqlQueryTagVariables,
} from '@nao/shared/sql-query-tag';
import {
	LLM_ACCESS_MODES,
	type LlmProvider,
	type LlmSelectedModel,
	MAX_BUDGET_LIMIT_USD,
	providerLabel,
	SEMANTIC_LAYER_MODES,
} from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { listDatabricksChatEndpoints } from '../agents/databricks';
import { getProviderAuth, isManagedProvider, KNOWN_MODELS } from '../agents/providers';
import { getDatabaseObjects } from '../agents/user-rules';
import { env, isCloud } from '../env';
import * as chatQueries from '../queries/chat.queries';
import * as crQueries from '../queries/context-recommendation.queries';
import * as mcpEndpointQueries from '../queries/mcp-endpoint.queries';
import * as warehouseProvisioningJobQueries from '../queries/onboarding/warehouse-provisioning-job.queries';
import * as projectQueries from '../queries/project.queries';
import * as discordConfigQueries from '../queries/project-discord-config.queries';
import * as discordLinkQueries from '../queries/project-discord-link.queries';
import * as llmConfigQueries from '../queries/project-llm-config.queries';
import * as mattermostConfigQueries from '../queries/project-mattermost-config.queries';
import * as savedPromptQueries from '../queries/project-saved-prompt.queries';
import * as slackConfigQueries from '../queries/project-slack-config.queries';
import * as teamsConfigQueries from '../queries/project-teams-config.queries';
import * as telegramConfigQueries from '../queries/project-telegram-config.queries';
import * as whatsappConfigQueries from '../queries/project-whatsapp-config.queries';
import * as projectWhatsappLinkQueries from '../queries/project-whatsapp-link.queries';
import * as storyQueries from '../queries/story.queries';
import * as userQueries from '../queries/user.queries';
import { resolveSeatedProjectRole } from '../services/cloud-billing-access.service';
import {
	createGitContext,
	createSafeFileAccess,
	createStrictFileAccess,
} from '../services/context-explorer-access.service';
import { getDecisionKeysByLlmProvider } from '../services/decision.service';
import {
	type DefaultModelsOverview,
	getDefaultModelsOverview,
	type IntegrationModel,
	listIntegrationModels,
	MODEL_INTEGRATIONS,
	updateIntegrationModel,
} from '../services/default-models.service';
import { discordService } from '../services/discord';
import { canUseDiscordInProject, DiscordConnectionError, validateDiscordConnection } from '../services/discord-helpers';
import { hasFeature, LICENSE_FEATURES } from '../services/license.service';
import { deleteBoundaryFile, saveBoundaryFile } from '../services/map-boundary-files';
import { mattermostService } from '../services/mattermost';
import { MattermostConnectionError, validateMattermostConnection } from '../services/mattermost-helpers';
import { mcpService } from '../services/mcp';
import { removeProjectMember } from '../services/membership.service';
import { posthog, PostHogEvent } from '../services/posthog';
import { getMissingProjectEnvVars, reconcileProjectReadiness, updateProjectEnvVars } from '../services/project.service';
import { isProjectSetupComplete } from '../services/project-readiness.service';
import { listShareableMembers } from '../services/project-sharing.service';
import { assertNoProjectSyncWritingFiles, startProjectSync } from '../services/project-sync.service';
import { slackService } from '../services/slack';
import {
	disconnectSlackWorkspace,
	isSlackOAuthConfigured,
	withSlackConnectionLock,
} from '../services/slack-oauth.service';
import { isSourceAllowedByOperator, readableSourcesFromSettings } from '../services/source-reader';
import { resolveDefaultDatabaseId } from '../services/sql-query-tag.service';
import { listAvailableTranscribeModels as getAvailableTranscribeModels } from '../services/transcribe.service';
import { resolveAvailableUserGroupAccess } from '../services/user-group-availability.service';
import {
	flagRecipientsWithTableAccess,
	isDatabaseObjectAllowed,
	resolveWarehouseTableAccess,
} from '../services/user-group-context-access.service';
import {
	getAvailableModelsForUser,
	getDefaultChatModelForUser,
	getLlmAccessReadiness,
	seedAllUsersLlmAccess,
} from '../services/user-group-llm-access.service';
import {
	createWarehouseConnection,
	getWarehouseConfigSummary,
	saveWarehouseConnectionCredentials,
} from '../services/warehouse-connection-credentials';
import {
	getProjectWarehouseCredentialsSummaries,
	updateProjectGithubContextToken,
	updateProjectWarehouseCredentials,
} from '../services/warehouse-credentials';
import { AgentSettings } from '../types/agent-settings';
import type { ContextUsage, MessageModel } from '../types/chat';
import {
	configLlmProviderSchema,
	customModelMetadataSchema,
	llmConfigSchema,
	llmProviderSchema,
	llmSelectedModelSchema,
	modelSettingsMapSchema,
	type ProviderSettings,
} from '../types/llm';
import { githubFineGrainedAccessTokenSchema } from '../types/onboarding/warehouse-provisioning';
import { warehouseConnectionCredentialsUpdateSchema, warehouseCredentialsSchema } from '../types/warehouse';
import { getChatContextUsage } from '../utils/chat-context-usage';
import { isValidIsoDateString } from '../utils/date';
import {
	getEnvApiKey,
	getEnvBaseUrl,
	getEnvBaseUrls,
	getEnvProviders,
	getProjectAvailableModelsForConfigs,
	getProjectConfigLlm,
	getProjectModelNameResolver,
	hasEnvApiKey,
	isServerApiKey,
	projectEndpointSettings,
	resolveProviderSettings,
} from '../utils/llm';
import { logger, serializeError } from '../utils/logger';
import {
	extractConfiguredSemanticLayer,
	extractConfiguredSqlQueryTag,
	extractRequiredEnvVars,
} from '../utils/nao-config';
import { findConfigLlmProvider } from '../utils/nao-config-llm';
import { toChatPreview } from '../utils/query-result-preview';
import { assertSafeHost, parseAndValidateGeoJson, safeFetch } from '../utils/safe-fetch';
import { buildCredentialPreviews, getProcessEnvSourcedVarNames, previewApiKey } from '../utils/utils';
import {
	adminProtectedProcedure,
	advancedSettingsProtectedProcedure,
	assertCanManageUserAccount,
	cloudBillingAdminProcedure,
	contextAdminProtectedProcedure,
	projectProtectedProcedure,
	protectedProcedure,
	publicProcedure,
	rateLimitedBy,
} from './trpc';

const isoDateString = z.string().refine(isValidIsoDateString, {
	message: 'Must be a valid YYYY-MM-DD date',
});

const readableSourcesSchema = z
	.array(z.string().max(MAX_SOURCE_LENGTH).transform(normalizeReadableSourceInput))
	.max(MAX_READABLE_SOURCES)
	.transform((sources) => [...new Set(sources)]);

const backgroundModelSelectionSchema = z.object({
	provider: llmProviderSchema,
	modelId: z.string().min(1),
	llmConfigId: z.string().min(1).optional(),
});

const backgroundModelCategoriesSchema = z.object(
	Object.fromEntries(
		BACKGROUND_MODEL_CATEGORIES.map((category) => [category, backgroundModelSelectionSchema.optional()]),
	) as Record<(typeof BACKGROUND_MODEL_CATEGORIES)[number], z.ZodOptional<typeof backgroundModelSelectionSchema>>,
);

const defaultModelSettingsSchema = z.object({
	mode: z.enum(['single', 'perCategory']),
	chat: backgroundModelSelectionSchema.optional(),
	single: backgroundModelSelectionSchema.optional(),
	categories: backgroundModelCategoriesSchema.optional(),
});

const integrationModelInputSchema = z.object({
	modelProvider: llmProviderSchema.optional(),
	modelId: z.string().optional(),
	llmConfigId: z.string().optional(),
});

function toIntegrationModelSelection(input: z.infer<typeof integrationModelInputSchema>): LlmSelectedModel | null {
	return input.modelProvider && input.modelId
		? {
				provider: input.modelProvider,
				modelId: input.modelId,
				...(input.llmConfigId && { llmConfigId: input.llmConfigId }),
			}
		: null;
}

function hasReplacementProviderCredentials(
	provider: LlmProvider,
	credentials: Record<string, string> | undefined,
): boolean {
	return (
		getProviderAuth(provider).extraFields?.some(
			(field) => (field.secret || field.name === 'keyFile') && Boolean(credentials?.[field.name]),
		) ?? false
	);
}

const httpUrlSchema = z.url().refine((value) => ['http:', 'https:'].includes(new URL(value).protocol), {
	message: 'Enter a valid HTTP or HTTPS URL',
});

function toDiscordConfigResponse(config: discordConfigQueries.DiscordConfig) {
	return {
		applicationId: config.applicationId,
		botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
		publicKey: config.publicKey,
		modelSelection: config.modelSelection,
		mentionRoleIds: config.mentionRoleIds ?? [],
		respondToChannelIds: config.respondToChannelIds ?? [],
		fallbackUserEmail: config.fallbackUserEmail ?? '',
		hideAnswerLink: config.hideAnswerLink ?? false,
	};
}

/** The server's own API key only ever goes to the server's own endpoint. */
function assertEnvKeyKeepsEnvBaseUrl(provider: LlmProvider, baseUrl: string | undefined): void {
	if (baseUrl && baseUrl !== getEnvBaseUrl(provider)) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'Enter an API key to use a custom base URL. The server key only goes to its own endpoint.',
		});
	}
}

/** Refused up front so the admin hears why, before a chat would fail on the same check. */
async function assertPublicBaseUrl(baseUrl: string): Promise<void> {
	const { protocol, hostname } = new URL(baseUrl);
	if (protocol !== 'https:' && protocol !== 'http:') {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'The base URL must use http or https.' });
	}
	try {
		await assertSafeHost(hostname);
	} catch (error) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: (error as Error).message });
	}
}

async function resolveDatabricksListingSettings(
	projectId: string,
	input: { configId?: string; baseUrl?: string; apiKey?: string; credentials?: Record<string, string> },
): Promise<ProviderSettings> {
	const saved = await resolveProviderSettings(projectId, 'databricks', input.configId);
	const baseUrl = input.baseUrl || saved?.baseURL;
	if (!baseUrl) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Enter the workspace URL first.' });
	}
	if (isCloud && input.baseUrl) {
		await assertPublicBaseUrl(input.baseUrl);
	}
	const isSavedWorkspace = saved?.baseURL === baseUrl;
	if (input.apiKey || input.credentials?.clientSecret) {
		return {
			apiKey: input.apiKey ?? '',
			credentials: { ...(isSavedWorkspace && saved.credentials), ...input.credentials },
			...projectEndpointSettings(baseUrl),
		};
	}
	if (!isSavedWorkspace) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'Enter a personal access token or service principal credentials for this workspace.',
		});
	}
	return saved;
}

async function resolveDiscordFallbackUser(projectId: string, email: string) {
	const user = await userQueries.getUser({ email });
	if (!user) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: `No user found with the email ${email}.` });
	}
	const role = await projectQueries.getUserRoleInProject(projectId, user.id);
	if (!canUseDiscordInProject(role)) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: `${email} does not have access to this project.` });
	}
	return user;
}

async function listProjectMembersToShareWith(projectId: string | null | undefined, userId: string) {
	if (!projectId) {
		return [];
	}
	await getRoleInProjectOrThrow(projectId, userId);
	return listShareableMembers(projectId, userId);
}

async function listProjectMembersToShareStoryWith(storyId: string, userId: string) {
	const projectId = await storyQueries.getStoryProjectId(storyId);
	if (!projectId) {
		return [];
	}
	const role = await getRoleInProjectOrThrow(projectId, userId);
	if (role !== 'admin' && !(await storyQueries.canUserAccessStory(storyId, userId))) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this story.' });
	}
	return listShareableMembers(projectId, userId);
}

async function getRoleInProjectOrThrow(projectId: string, userId: string) {
	const role = await projectQueries.getUserRoleInProject(projectId, userId);
	if (!role) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this project.' });
	}
	return role;
}

const boundaryUploadSchema = z.object({ fileName: z.string().trim().min(1).max(255), geojson: z.unknown() });

const limitOutboundFetchesByUser = rateLimitedBy('outbound-fetch', (ctx: { user: { id: string } }) => ctx.user.id);
const limitLlmConfigWritesByProject = rateLimitedBy(
	'llm-config-write',
	(ctx: { project: { id: string } }) => ctx.project.id,
);

const BOUNDARY_SOURCE_MESSAGE = 'Provide either a GeoJSON URL or an uploaded GeoJSON file.';

type BoundarySource = Pick<CustomBoundarySet, 'url' | 'file' | 'featureCount'>;

async function storeBoundarySource(
	projectId: string,
	input: { url?: string; upload?: z.infer<typeof boundaryUploadSchema> },
): Promise<BoundarySource> {
	if (input.upload) {
		try {
			return await saveBoundaryFile(projectId, input.upload);
		} catch (error) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: `Could not save the GeoJSON file: ${error instanceof Error ? error.message : String(error)}`,
			});
		}
	}
	const url = input.url ?? '';
	return { url, featureCount: await validateBoundarySource(url) };
}

function normalizeReadableSourceInput(source: string, ctx: z.RefinementCtx): string {
	const normalized = normalizeReadableSource(source);
	if (!normalized) {
		ctx.addIssue({ code: 'custom', message: READABLE_SOURCE_FORMAT_MESSAGE });
		return z.NEVER;
	}
	if (!isSourceAllowedByOperator(normalized)) {
		ctx.addIssue({
			code: 'custom',
			message: `${normalized} is outside the buckets this nao instance may read (NAO_READABLE_BUCKETS).`,
		});
		return z.NEVER;
	}
	return normalized;
}

async function validateBoundarySource(url: string): Promise<number> {
	try {
		const text = await safeFetch(url);
		return parseAndValidateGeoJson(text).featureCount;
	} catch (error) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: `Could not load boundaries from URL: ${error instanceof Error ? error.message : String(error)}`,
			cause: error,
		});
	}
}

function assertCloudWarehouseCredentialEditing(): void {
	if (!isCloud) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Warehouse credential editing is only available on nao Cloud.',
		});
	}
}

async function assertConnectMyDataProject(projectId: string): Promise<void> {
	if (!(await warehouseProvisioningJobQueries.isConnectMyDataProject(projectId))) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Adding warehouse connections is only available for Connect My Data projects.',
		});
	}
}

export const projectRoutes = {
	listForCurrentUser: protectedProcedure.query(async ({ ctx }) => {
		const projects = await projectQueries.listUserProjectsWithRoles(ctx.user.id);
		return projects.map(({ project, userRole }) => ({
			id: project.id,
			orgId: project.orgId,
			name: project.name,
			type: project.type,
			path: project.path,
			createdAt: project.createdAt,
			updatedAt: project.updatedAt,
			deployedAt: project.deployedAt,
			userRole,
		}));
	}),

	getCurrent: protectedProcedure.query(async ({ ctx }) => {
		const project = await projectQueries.getProjectByUserId(ctx.user.id, ctx.selectedProjectId);
		if (!project) {
			return null;
		}
		const storedRole = await projectQueries.getUserRoleInProject(project.id, ctx.user.id);
		const userRole = await resolveSeatedProjectRole(project, ctx.user.id, storedRole);
		return {
			id: project.id,
			name: project.name,
			path: project.path,
			userRole,
			pinsResetAt: project.defaultModels?.pinsResetAt ?? null,
		};
	}),

	rename: adminProtectedProcedure
		.input(z.object({ projectId: z.string(), name: z.string().trim().min(1).max(100) }))
		.mutation(async ({ ctx, input }) => {
			if (input.projectId !== ctx.project.id) {
				throw new TRPCError({
					code: 'CONFLICT',
					message: 'The selected project changed. Reload the page and try again.',
				});
			}
			const renamed = await projectQueries.renameProject(ctx.project.id, ctx.project.orgId, input.name);
			if (!renamed) {
				throw new TRPCError({ code: 'CONFLICT', message: `A project named "${input.name}" already exists.` });
			}
		}),

	isCurrentSetupComplete: protectedProcedure.query(async ({ ctx }) => {
		const project = await projectQueries.getProjectByUserId(ctx.user.id, ctx.selectedProjectId);
		return project ? isProjectSetupComplete(project) : false;
	}),

	getDatabaseObjects: projectProtectedProcedure
		.output(
			z.array(
				z.object({
					type: z.string(),
					database: z.string(),
					schema: z.string(),
					table: z.string(),
					fqdn: z.string(),
				}),
			),
		)
		.query(async ({ ctx }) => {
			if (!ctx.project?.path) {
				return [];
			}
			const access = await resolveWarehouseTableAccess(ctx.project.id, ctx.user.id, ctx.project.path);
			return getDatabaseObjects(ctx.project.path).filter((object) => isDatabaseObjectAllowed(access, object));
		}),

	getLlmConfigs: projectProtectedProcedure
		.output(
			z.object({
				projectConfigs: z.array(
					llmConfigSchema.extend({
						availableModels: z.array(z.object({ id: z.string(), name: z.string() })),
					}),
				),
				configProviders: z.array(configLlmProviderSchema),
				envProviders: z.array(llmProviderSchema),
				decisionKeyProviders: z.array(llmProviderSchema),
				envBaseUrls: z.record(z.string(), z.string()),
			}),
		)
		.query(async ({ ctx }) => {
			if (!ctx.project) {
				return {
					projectConfigs: [],
					configProviders: [],
					envProviders: [],
					decisionKeyProviders: [],
					envBaseUrls: {},
				};
			}

			const configs = await llmConfigQueries.getProjectLlmConfigs(ctx.project.id);
			const availableModels = await getProjectAvailableModelsForConfigs(
				ctx.project.id,
				configs.map((config) => config.id),
			);

			const projectConfigs = configs.map((c) => ({
				id: c.id,
				name: c.name,
				provider: c.provider as LlmProvider,
				credentialSource: c.credentialSource,
				apiKeyPreview: previewApiKey(c.apiKey),
				credentialPreviews: buildCredentialPreviews(c.credentials),
				enabledModels: c.enabledModels ?? [],
				availableModels: availableModels
					.filter((model) => model.llmConfigId === c.id)
					.map((model) => ({ id: model.modelId, name: model.name })),
				customModels: c.customModels ?? [],
				modelSettings: c.modelSettings ?? {},
				baseUrl: c.baseUrl ?? null,
				createdAt: c.createdAt,
				updatedAt: c.updatedAt,
			}));

			const configLlm = await getProjectConfigLlm(ctx.project.id);
			const configProviders = (configLlm?.providers ?? []).map((p) => ({
				provider: p.provider,
				apiKeyPreview: previewApiKey(p.apiKey),
				credentialPreviews: buildCredentialPreviews(p.credentials),
				enabledModels: p.enabledModels,
				customModels: p.customModels,
				modelSettings: p.modelSettings,
				baseUrl: p.baseUrl,
			}));

			// nao chat also exports config credentials to the environment; show each provider once.
			const envProviders = getEnvProviders().filter(
				(provider) => !configProviders.some((p) => p.provider === provider),
			);

			return {
				projectConfigs,
				configProviders,
				envProviders,
				decisionKeyProviders: [...(await getDecisionKeysByLlmProvider(ctx.project.id)).keys()],
				envBaseUrls: getEnvBaseUrls(),
			};
		}),

	getLlmAccessReadiness: adminProtectedProcedure.query(({ ctx }) => {
		return getLlmAccessReadiness(ctx.project.id);
	}),

	updateLlmAccessMode: adminProtectedProcedure
		.input(z.object({ mode: z.enum(LLM_ACCESS_MODES) }))
		.mutation(async ({ ctx, input }) => {
			if (
				input.mode === 'user_group' &&
				!(await hasFeature(LICENSE_FEATURES.userGroups, { projectId: ctx.project.id }))
			) {
				throw new TRPCError({
					code: 'FORBIDDEN',
					message: 'An Enterprise user-groups license is required to configure group LLM access.',
				});
			}
			if (input.mode === 'user_group') {
				await seedAllUsersLlmAccess(ctx.project.id);
			}
			if (input.mode === 'user_group' && !(await getLlmAccessReadiness(ctx.project.id)).canEnable) {
				throw new TRPCError({
					code: 'BAD_REQUEST',
					message: 'Assign at least one active LLM credential to a user group before enabling restrictions.',
				});
			}
			return { mode: await projectQueries.updateLlmAccessMode(ctx.project.id, input.mode) };
		}),

	/** Get all available models for the current project (for user model selection) */
	listAvailableTranscribeModels: projectProtectedProcedure
		.output(
			z.array(
				z.object({
					provider: llmProviderSchema,
					modelId: z.string(),
					name: z.string(),
					baseUrl: z.string().nullable(),
					llmConfigId: z.string().optional(),
					llmConfigName: z.string().optional(),
				}),
			),
		)
		.query(async ({ ctx }) => {
			if (!ctx.project) {
				return [];
			}
			return getAvailableModelsForUser(ctx.project.id, ctx.user.id);
		}),

	upsertLlmConfig: adminProtectedProcedure
		.use(limitLlmConfigWritesByProject)
		.input(
			z.object({
				configId: z.string().optional(),
				name: z.string().trim().min(1).max(80).optional(),
				provider: llmProviderSchema,
				apiKey: z.string().min(1).optional(),
				credentials: z.record(z.string(), z.string()).optional(),
				enabledModels: z.array(z.string()).optional(),
				customModels: z.array(customModelMetadataSchema).optional(),
				modelSettings: modelSettingsMapSchema.optional(),
				baseUrl: z.string().url().optional().or(z.literal('')),
			}),
		)
		.output(llmConfigSchema.omit({ createdAt: true, updatedAt: true }))
		.mutation(async ({ ctx, input }) => {
			if (isManagedProvider(input.provider)) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: 'The nao-managed provider is configured by nao.' });
			}
			if (isCloud && input.baseUrl) {
				await assertPublicBaseUrl(input.baseUrl);
			}
			const existingConfig = input.configId
				? await llmConfigQueries.getProjectLlmConfigById(ctx.project.id, input.configId)
				: input.name
					? null
					: await llmConfigQueries.getProjectLlmConfigByProvider(ctx.project.id, input.provider);
			const inheritedConfig = existingConfig
				? null
				: findConfigLlmProvider(await getProjectConfigLlm(ctx.project.id), input.provider);
			const envApiKey = getEnvApiKey(input.provider);
			const decisionApiKey = (await getDecisionKeysByLlmProvider(ctx.project.id)).get(input.provider);

			const hasNewCredentials = Object.values(input.credentials ?? {}).some(Boolean);
			const hasReplacementCredentials =
				Boolean(input.apiKey) || hasReplacementProviderCredentials(input.provider, input.credentials);
			const credentialSource =
				!hasReplacementCredentials &&
				(existingConfig?.credentialSource === 'env' ||
					(!existingConfig && !inheritedConfig && hasEnvApiKey(input.provider)))
					? 'env'
					: 'database';
			const credentials = hasNewCredentials
				? {
						...(existingConfig?.credentials ?? inheritedConfig?.credentials),
						...input.credentials,
					}
				: (inheritedConfig?.credentials ?? undefined);

			let apiKey: string | null;

			if (credentialSource === 'env') {
				apiKey = existingConfig ? null : '';
			} else if (input.apiKey) {
				apiKey = input.apiKey;
			} else if (hasNewCredentials) {
				apiKey = '';
			} else if (existingConfig) {
				apiKey = null;
			} else if (inheritedConfig?.apiKey) {
				apiKey = inheritedConfig.apiKey;
			} else if (envApiKey) {
				apiKey = envApiKey;
			} else if (decisionApiKey) {
				apiKey = decisionApiKey;
			} else if (getProviderAuth(input.provider).apiKey !== 'required') {
				apiKey = '';
			} else {
				throw new Error(
					`API key is required for ${input.provider}. Provide one or set it as an environment variable.`,
				);
			}

			if (credentialSource === 'env' || isServerApiKey(input.provider, apiKey ?? existingConfig?.apiKey)) {
				assertEnvKeyKeepsEnvBaseUrl(input.provider, input.baseUrl);
			}

			const enabledModels = input.enabledModels ?? [];
			const customModels = (input.customModels ?? []).filter((m) => enabledModels.includes(m.id));
			const modelSettings = input.modelSettings
				? Object.fromEntries(
						Object.entries(input.modelSettings).filter(([modelId]) => enabledModels.includes(modelId)),
					)
				: undefined;

			const values = {
				projectId: ctx.project.id,
				name: input.name ?? existingConfig?.name ?? providerLabel(input.provider),
				provider: input.provider,
				credentialSource,
				apiKey,
				credentials,
				enabledModels,
				customModels,
				modelSettings,
				baseUrl: credentialSource === 'env' ? null : input.baseUrl || null,
			};
			const config = await handleLlmConfigQuery(values.name, () =>
				input.configId || input.name
					? llmConfigQueries.saveProjectLlmConfig(
							values as Parameters<typeof llmConfigQueries.saveProjectLlmConfig>[0],
							input.configId,
						)
					: llmConfigQueries.upsertProjectLlmConfig(
							values as Parameters<typeof llmConfigQueries.upsertProjectLlmConfig>[0],
						),
			);

			return {
				id: config.id,
				name: config.name,
				provider: config.provider as LlmProvider,
				credentialSource: config.credentialSource,
				apiKeyPreview: previewApiKey(config.apiKey),
				credentialPreviews: buildCredentialPreviews(config.credentials),
				enabledModels: config.enabledModels ?? [],
				customModels: config.customModels ?? [],
				modelSettings: config.modelSettings ?? {},
				baseUrl: config.baseUrl ?? null,
			};
		}),

	listDatabricksServingEndpoints: adminProtectedProcedure
		.use(limitOutboundFetchesByUser)
		.input(
			z.object({
				configId: z.string().optional(),
				baseUrl: z.string().optional(),
				apiKey: z.string().optional(),
				credentials: z.record(z.string(), z.string()).optional(),
			}),
		)
		.output(z.array(z.string()))
		.mutation(async ({ ctx, input }) => {
			const settings = await resolveDatabricksListingSettings(ctx.project.id, input);
			try {
				return await listDatabricksChatEndpoints(settings);
			} catch (error) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: (error as Error).message });
			}
		}),

	deleteLlmConfig: adminProtectedProcedure
		.use(limitLlmConfigWritesByProject)
		.input(z.union([z.object({ configId: z.string().min(1) }), z.object({ provider: llmProviderSchema })]))
		.output(z.object({ success: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			if ('configId' in input) {
				await llmConfigQueries.deactivateProjectLlmConfig(ctx.project.id, input.configId);
			} else {
				await llmConfigQueries.deleteProjectLlmConfig(ctx.project.id, input.provider);
			}
			return { success: true };
		}),

	getSlackConfig: projectProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, webhookUrl: '', oauthInstallUrl: '' };
		}

		const config = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);

		const projectConfig = config
			? {
					isOAuth: config.isOAuth,
					hasManualConfig: config.hasManualConfig,
					botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
					signingSecretPreview: config.signingSecret
						? config.signingSecret.slice(0, 4) + '...' + config.signingSecret.slice(-4)
						: '',
					appTokenPreview: config.appToken
						? config.appToken.slice(0, 4) + '...' + config.appToken.slice(-4)
						: '',
					transportMode: config.transportMode,
					modelSelection: config.modelSelection,
					autoCreateUsersEnabled: config.autoCreateUsersEnabled,
					autoCreateUsersDomains: config.autoCreateUsersDomains,
					replyMode: config.replyMode,
					dmScopeMissing: config.dmScopeMissing,
					dmThreadsEnabled: config.dmThreadsEnabled,
				}
			: null;

		const baseUrl = env.BETTER_AUTH_URL || 'http://localhost:3000';
		const oauthInstallUrl = new URL('/api/slack/oauth/install', baseUrl);
		oauthInstallUrl.searchParams.set('projectId', ctx.project.id);
		return {
			projectConfig,
			webhookUrl: `${baseUrl}/api/webhooks/slack/${ctx.project.id}`,
			oauthInstallUrl: isSlackOAuthConfigured() ? oauthInstallUrl.toString() : '',
		};
	}),

	upsertSlackConfig: adminProtectedProcedure
		.input(
			z
				.object({
					botToken: z.string().min(1),
					signingSecret: z.string().default(''),
					appToken: z.string().default(''),
					transportMode: z.enum(['webhook', 'socket']).default('webhook'),
					modelProvider: llmProviderSchema.optional(),
					modelId: z.string().optional(),
					llmConfigId: z.string().optional(),
				})
				.refine(
					(value) =>
						value.transportMode === 'socket' ? value.appToken.length > 0 : value.signingSecret.length > 0,
					{
						message:
							'Webhook mode requires a signing secret; Socket Mode requires an app-level token (xapp-...).',
					},
				),
		)
		.mutation(async ({ ctx, input }) => {
			const config = await withSlackConnectionLock(ctx.project.id, async () => {
				const existingConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
				if (existingConfig?.isOAuth) {
					throw new TRPCError({
						code: 'CONFLICT',
						message: 'Disconnect the OAuth Slack connection before saving manual credentials.',
					});
				}
				return slackConfigQueries.upsertProjectSlackConfig({
					projectId: ctx.project.id,
					botToken: input.botToken,
					signingSecret: input.signingSecret,
					appToken: input.appToken,
					transportMode: input.transportMode,
					modelProvider: input.modelProvider,
					modelId: input.modelId,
					llmConfigId: input.llmConfigId,
				});
			});

			posthog.capture(ctx.user.id, PostHogEvent.SlackConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				transport_mode: input.transportMode,
			});

			const refreshedConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
			await slackService.syncProjectSocketMode(refreshedConfig, ctx.project.id);

			return {
				botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
				signingSecretPreview: config.signingSecret
					? config.signingSecret.slice(0, 4) + '...' + config.signingSecret.slice(-4)
					: '',
				appTokenPreview: config.appToken ? config.appToken.slice(0, 4) + '...' + config.appToken.slice(-4) : '',
				transportMode: config.transportMode,
				modelSelection: config.modelSelection,
				replyMode: config.replyMode,
			};
		}),

	updateSlackModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'slack', toIntegrationModelSelection(input)),
		),

	updateSlackReplyMode: adminProtectedProcedure
		.input(z.object({ replyMode: z.enum(['thread', 'mention']) }))
		.mutation(async ({ ctx, input }) => {
			await slackConfigQueries.updateProjectSlackReplyMode(ctx.project.id, input.replyMode);
			const refreshedConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
			await slackService.syncProjectSocketMode(refreshedConfig, ctx.project.id);
			return { replyMode: input.replyMode };
		}),

	updateSlackDmThreads: adminProtectedProcedure
		.input(z.object({ enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await slackConfigQueries.updateProjectSlackDmThreads(ctx.project.id, input.enabled);
			const refreshedConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
			await slackService.syncProjectSocketMode(refreshedConfig, ctx.project.id);
			return { dmThreadsEnabled: input.enabled };
		}),

	updateSlackAutoCreateUsers: adminProtectedProcedure
		.input(
			z.object({
				enabled: z.boolean(),
				domains: z.array(z.string().trim().toLowerCase()).default([]),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const cleanedDomains = [...new Set(input.domains.map((d) => d.trim()).filter((d) => d.length > 0))];
			if (input.enabled && cleanedDomains.length === 0) {
				throw new TRPCError({
					code: 'BAD_REQUEST',
					message: 'At least one allowed domain is required to auto-create users from Slack.',
				});
			}
			await slackConfigQueries.updateProjectSlackAutoCreateUsers(ctx.project.id, input.enabled, cleanedDomains);
			const refreshedConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
			await slackService.syncProjectSocketMode(refreshedConfig, ctx.project.id);
			return { enabled: input.enabled, domains: cleanedDomains };
		}),

	deleteSlackConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		const disconnectedOAuth = await disconnectSlackWorkspace(ctx.project.id);
		if (!disconnectedOAuth) {
			await slackConfigQueries.deleteProjectSlackConfig(ctx.project.id);
		}
		await slackService.stopProject(ctx.project.id);
		if (disconnectedOAuth) {
			const manualConfig = await slackConfigQueries.getProjectSlackConfig(ctx.project.id);
			await slackService.syncProjectSocketMode(manualConfig, ctx.project.id);
		}
		return { success: true };
	}),

	getTeamsConfig: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, projectId: '' };
		}

		const config = await teamsConfigQueries.getProjectTeamsConfig(ctx.project.id);

		const projectConfig = config
			? {
					appIdPreview: config.appId.slice(0, 4) + '...' + config.appId.slice(-4),
					appPasswordPreview: config.appPassword.slice(0, 4) + '...' + config.appPassword.slice(-4),
					tenantIdPreview: config.tenantId.slice(0, 4) + '...' + config.tenantId.slice(-4),
					modelSelection: config.modelSelection,
				}
			: null;

		const baseUrl = env.BETTER_AUTH_URL || 'http://localhost:3000';
		return {
			projectConfig,
			projectId: ctx.project.id,
			redirectUrl: baseUrl,
			webhookUrl: `${baseUrl}/api/webhooks/teams/${ctx.project.id}`,
		};
	}),

	upsertTeamsConfig: adminProtectedProcedure
		.input(
			z.object({
				appId: z.string().min(1),
				appPassword: z.string().min(1),
				tenantId: z.string().min(1),
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const config = await teamsConfigQueries.upsertProjectTeamsConfig({
				projectId: ctx.project.id,
				appId: input.appId,
				appPassword: input.appPassword,
				tenantId: input.tenantId,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				llmConfigId: input.llmConfigId,
			});

			posthog.capture(ctx.user.id, PostHogEvent.TeamsConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
			});

			return {
				appIdPreview: config.appId.slice(0, 4) + '...' + config.appId.slice(-4),
				appPasswordPreview: config.appPassword.slice(0, 4) + '...' + config.appPassword.slice(-4),
				tenantIdPreview: config.tenantId.slice(0, 4) + '...' + config.tenantId.slice(-4),
				modelSelection: config.modelSelection,
			};
		}),

	updateTeamsModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'teams', toIntegrationModelSelection(input)),
		),

	deleteTeamsConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await teamsConfigQueries.deleteProjectTeamsConfig(ctx.project.id);
		return { success: true };
	}),

	getTelegramConfig: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, projectId: '' };
		}

		const config = await telegramConfigQueries.getProjectTelegramConfig(ctx.project.id);

		const projectConfig = config
			? {
					botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
					modelSelection: config.modelSelection,
				}
			: null;

		const baseUrl = env.BETTER_AUTH_URL || 'http://localhost:3000';
		return {
			projectConfig,
			projectId: ctx.project.id,
			webhookUrl: `${baseUrl}/api/webhooks/telegram/${ctx.project.id}`,
		};
	}),

	upsertTelegramConfig: adminProtectedProcedure
		.input(
			z.object({
				botToken: z.string().min(1),
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const config = await telegramConfigQueries.upsertProjectTelegramConfig({
				projectId: ctx.project.id,
				botToken: input.botToken,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				llmConfigId: input.llmConfigId,
			});

			posthog.capture(ctx.user.id, PostHogEvent.TelegramConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
			});

			return {
				botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
				modelSelection: config.modelSelection,
			};
		}),

	updateTelegramModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'telegram', toIntegrationModelSelection(input)),
		),

	deleteTelegramConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await telegramConfigQueries.deleteProjectTelegramConfig(ctx.project.id);
		return { success: true };
	}),

	getMattermostConfig: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, projectId: '', connected: false };
		}

		const config = await mattermostConfigQueries.getProjectMattermostConfig(ctx.project.id);
		const projectConfig = config
			? {
					baseUrl: config.baseUrl,
					botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
					modelSelection: config.modelSelection,
					interactiveButtonsEnabled: config.interactiveButtonsEnabled,
					callbackUrl: config.callbackUrl ?? '',
				}
			: null;

		return {
			projectConfig,
			projectId: ctx.project.id,
			connected: mattermostService.getAdapter(ctx.project.id) !== null,
		};
	}),

	upsertMattermostConfig: adminProtectedProcedure
		.input(
			z.object({
				baseUrl: httpUrlSchema,
				botToken: z.string().min(1),
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().optional(),
				interactiveButtonsEnabled: z.boolean().default(false),
				callbackUrl: z.union([z.literal(''), httpUrlSchema]).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				await validateMattermostConnection({
					baseUrl: input.baseUrl,
					botToken: input.botToken,
				});
			} catch (error) {
				throw new TRPCError({
					code: 'BAD_REQUEST',
					message:
						error instanceof MattermostConnectionError
							? error.message
							: 'Could not verify the Mattermost connection. Try again.',
				});
			}

			const config = await mattermostConfigQueries.upsertProjectMattermostConfig({
				projectId: ctx.project.id,
				baseUrl: input.baseUrl,
				botToken: input.botToken,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				llmConfigId: input.llmConfigId,
				interactiveButtonsEnabled: input.interactiveButtonsEnabled,
				callbackUrl: input.callbackUrl,
			});
			try {
				await mattermostService.syncProject(config, ctx.project.id);
			} catch {
				throw new TRPCError({
					code: 'INTERNAL_SERVER_ERROR',
					message: 'Mattermost connected, but the bot could not start. Try again.',
				});
			}

			posthog.capture(ctx.user.id, PostHogEvent.MattermostConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				interactive_buttons_enabled: input.interactiveButtonsEnabled,
			});

			return {
				baseUrl: config.baseUrl,
				botTokenPreview: config.botToken.slice(0, 4) + '...' + config.botToken.slice(-4),
				modelSelection: config.modelSelection,
				interactiveButtonsEnabled: config.interactiveButtonsEnabled,
				callbackUrl: config.callbackUrl ?? '',
			};
		}),

	updateMattermostModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'mattermost', toIntegrationModelSelection(input)),
		),

	deleteMattermostConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await mattermostConfigQueries.deleteProjectMattermostConfig(ctx.project.id);
		await mattermostService.stopProject(ctx.project.id);
		return { success: true };
	}),

	getDiscordConfig: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, projectId: '', connected: false, webhookUrl: '' };
		}

		const config = await discordConfigQueries.getProjectDiscordConfig(ctx.project.id);
		const baseUrl = env.BETTER_AUTH_URL || 'http://localhost:3000';
		return {
			projectConfig: config ? toDiscordConfigResponse(config) : null,
			projectId: ctx.project.id,
			connected: discordService.getAdapter(ctx.project.id) !== null,
			webhookUrl: `${baseUrl}/api/webhooks/discord/${ctx.project.id}`,
		};
	}),

	upsertDiscordConfig: adminProtectedProcedure
		.input(
			z.object({
				botToken: z.string().trim().min(1),
				applicationId: z.string().trim().min(1),
				publicKey: z
					.string()
					.trim()
					.regex(/^[0-9a-f]{64}$/i, 'Enter the 64-character hex public key from the Discord application.'),
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().optional(),
				mentionRoleIds: z.array(z.string()).optional(),
				respondToChannelIds: z.array(z.string()).optional(),
				fallbackUserEmail: z.string().trim().toLowerCase().optional(),
				hideAnswerLink: z.boolean().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			try {
				await validateDiscordConnection({ botToken: input.botToken });
			} catch (error) {
				throw new TRPCError({
					code: 'BAD_REQUEST',
					message:
						error instanceof DiscordConnectionError
							? error.message
							: 'Could not verify the Discord connection. Try again.',
				});
			}

			const fallbackUser = input.fallbackUserEmail
				? await resolveDiscordFallbackUser(ctx.project.id, input.fallbackUserEmail)
				: null;
			const config = await discordConfigQueries.upsertProjectDiscordConfig({
				...input,
				projectId: ctx.project.id,
				fallbackUserId: fallbackUser?.id,
				fallbackUserEmail: fallbackUser?.email,
			});
			try {
				await discordService.syncProject(config, ctx.project.id);
			} catch {
				throw new TRPCError({
					code: 'INTERNAL_SERVER_ERROR',
					message: 'Discord connected, but the bot could not start. Try again.',
				});
			}

			posthog.capture(ctx.user.id, PostHogEvent.DiscordConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
			});

			return toDiscordConfigResponse(config);
		}),

	updateDiscordModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'discord', toIntegrationModelSelection(input)),
		),

	deleteDiscordConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await discordConfigQueries.deleteProjectDiscordConfig(ctx.project.id);
		await discordService.stopProject(ctx.project.id);
		await discordLinkQueries.deleteLinkedDiscordUsers(ctx.project.id);
		return { success: true };
	}),

	regenerateMessagingProviderCode: adminProtectedProcedure
		.input(z.object({ userId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			const members = await projectQueries.listProjectMembersWithRoles(ctx.project.id);
			const isMember = members.some((m) => m.id === input.userId);
			if (!isMember) {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'User is not a member of this project' });
			}
			await assertCanManageUserAccount(
				ctx.user.id,
				input.userId,
				ctx.project.orgId,
				'regenerate their messaging code',
			);
			return await userQueries.regenerateMessagingProviderCode(input.userId);
		}),

	getCurrentUserMessagingProviderCode: projectProtectedProcedure.query(async ({ ctx }) => {
		const user = await userQueries.getUser({ id: ctx.user.id });
		if (!user) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found' });
		}
		return user.messagingProviderCode;
	}),

	regenerateCurrentUserMessagingProviderCode: projectProtectedProcedure.mutation(async ({ ctx }) => {
		return await userQueries.regenerateMessagingProviderCode(ctx.user.id);
	}),

	getWhatsappConfig: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return { projectConfig: null, projectId: '' };
		}

		const config = await whatsappConfigQueries.getProjectWhatsappConfig(ctx.project.id);

		const projectConfig = config
			? {
					accessTokenPreview: config.accessToken.slice(0, 4) + '...' + config.accessToken.slice(-4),
					appSecretPreview: config.appSecret.slice(0, 4) + '...' + config.appSecret.slice(-4),
					phoneNumberIdPreview: config.phoneNumberId.slice(0, 4) + '...' + config.phoneNumberId.slice(-4),
					verifyTokenPreview: config.verifyToken.slice(0, 4) + '...' + config.verifyToken.slice(-4),
					modelSelection: config.modelSelection,
				}
			: null;

		const baseUrl = env.BETTER_AUTH_URL || 'http://localhost:3000';
		return {
			projectConfig,
			projectId: ctx.project.id,
			webhookUrl: `${baseUrl}/api/webhooks/whatsapp/${ctx.project.id}`,
		};
	}),

	getCurrentUserWhatsappLinks: projectProtectedProcedure.query(async ({ ctx }) => {
		return await projectWhatsappLinkQueries.listLinkedWhatsappUsersByUserId(ctx.project.id, ctx.user.id);
	}),

	upsertWhatsappConfig: adminProtectedProcedure
		.input(
			z.object({
				accessToken: z.string().min(1),
				appSecret: z.string().min(1),
				phoneNumberId: z.string().min(1),
				verifyToken: z.string().min(1),
				modelProvider: llmProviderSchema.optional(),
				modelId: z.string().optional(),
				llmConfigId: z.string().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const config = await whatsappConfigQueries.upsertProjectWhatsappConfig({
				projectId: ctx.project.id,
				accessToken: input.accessToken,
				appSecret: input.appSecret,
				phoneNumberId: input.phoneNumberId,
				verifyToken: input.verifyToken,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
				llmConfigId: input.llmConfigId,
			});

			posthog.capture(ctx.user.id, PostHogEvent.WhatsappConfigured, {
				project_id: ctx.project.id,
				modelProvider: input.modelProvider,
				modelId: input.modelId,
			});

			return {
				accessTokenPreview: config.accessToken.slice(0, 4) + '...' + config.accessToken.slice(-4),
				appSecretPreview: config.appSecret.slice(0, 4) + '...' + config.appSecret.slice(-4),
				phoneNumberIdPreview: config.phoneNumberId.slice(0, 4) + '...' + config.phoneNumberId.slice(-4),
				verifyTokenPreview: config.verifyToken.slice(0, 4) + '...' + config.verifyToken.slice(-4),
				modelSelection: config.modelSelection,
			};
		}),

	updateWhatsappModelConfig: adminProtectedProcedure
		.input(integrationModelInputSchema)
		.mutation(({ ctx, input }) =>
			updateIntegrationModel(ctx.project.id, 'whatsapp', toIntegrationModelSelection(input)),
		),

	deleteWhatsappConfig: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await whatsappConfigQueries.deleteProjectWhatsappConfig(ctx.project.id);
		return { success: true };
	}),

	unlinkCurrentUserWhatsappLink: projectProtectedProcedure
		.input(
			z.object({
				whatsappUserId: z.string().min(1),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await projectWhatsappLinkQueries.deleteLinkedWhatsappUserByUserId(
				ctx.project.id,
				ctx.user.id,
				input.whatsappUserId,
			);
			return { success: true };
		}),

	listAllUsersWithRoles: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return [];
		}
		return projectQueries.listProjectMembersWithRoles(ctx.project.id);
	}),

	listUsersWithAccess: advancedSettingsProtectedProcedure.query(async ({ ctx }) => {
		return projectQueries.listUsersWithProjectAccessDetails(ctx.project.id);
	}),

	listTransferRecipients: adminProtectedProcedure
		.input(z.object({ fromUserId: z.string() }))
		.query(async ({ ctx, input }) => {
			const recipients = (await projectQueries.listUsersWithProjectAccess(ctx.project.id))
				.filter((user) => user.role !== 'viewer' && user.id !== input.fromUserId)
				.map(({ id, name, email }) => ({ id, name, email }));
			return flagRecipientsWithTableAccess(ctx.project.id, input.fromUserId, recipients);
		}),

	getProjectMembersByChatId: protectedProcedure
		.input(z.object({ chatId: z.string() }))
		.query(async ({ ctx, input }) =>
			listProjectMembersToShareWith(await chatQueries.getChatProjectId(input.chatId), ctx.user.id),
		),

	getProjectMembersByStoryId: protectedProcedure
		.input(z.object({ storyId: z.string() }))
		.query(async ({ ctx, input }) => listProjectMembersToShareStoryWith(input.storyId, ctx.user.id)),

	getKnownModels: publicProcedure.query(() => {
		return KNOWN_MODELS;
	}),

	getKnownTranscribeModels: projectProtectedProcedure.query(({ ctx }) => {
		return getAvailableTranscribeModels(ctx.project.id, ctx.user.id);
	}),

	removeProjectMember: adminProtectedProcedure
		.input(
			z.object({
				userId: z.string(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await removeProjectMember(ctx.project.id, input.userId);
		}),

	getSavedPrompts: projectProtectedProcedure.query(async ({ ctx }) => {
		return savedPromptQueries.listSavedPrompts(ctx.project.id);
	}),

	getProjectSavedPrompts: protectedProcedure
		.input(z.object({ projectId: z.string() }))
		.query(async ({ ctx, input }) => {
			if (!(await projectQueries.getUserRoleInProject(input.projectId, ctx.user.id))) {
				return [];
			}
			return savedPromptQueries.listSavedPrompts(input.projectId);
		}),

	createSavedPrompt: adminProtectedProcedure
		.input(
			z.object({
				title: z.string().trim().min(1).max(255),
				prompt: z.string().trim().min(1).max(10_000),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const saved = await savedPromptQueries.createSavedPrompt({
				projectId: ctx.project.id,
				title: input.title,
				prompt: input.prompt,
			});
			posthog.capture(ctx.user.id, PostHogEvent.SavedPromptCreated, {
				project_id: ctx.project.id,
				saved_prompt_id: saved.id,
			});
			return saved;
		}),

	updateSavedPrompt: adminProtectedProcedure
		.input(
			z.object({
				id: z.string(),
				title: z.string().trim().min(1).max(255).optional(),
				prompt: z.string().trim().min(1).max(10_000).optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const { id: promptId, ...data } = input;
			const updated = await savedPromptQueries.updateSavedPrompt(ctx.project.id, promptId, data);
			if (!updated) {
				throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Failed to update saved prompt' });
			}
			posthog.capture(ctx.user.id, PostHogEvent.SavedPromptUpdated, {
				project_id: ctx.project.id,
				saved_prompt_id: promptId,
			});
			return updated;
		}),

	deleteSavedPrompt: adminProtectedProcedure
		.input(z.object({ promptId: z.string() }))
		.mutation(async ({ ctx, input }) => {
			await savedPromptQueries.deleteSavedPrompt(ctx.project.id, input.promptId);
			posthog.capture(ctx.user.id, PostHogEvent.SavedPromptDeleted, {
				project_id: ctx.project.id,
				saved_prompt_id: input.promptId,
			});
		}),

	getAgentSettings: projectProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			return null;
		}

		const { isSandboxAvailable } = await import('../agents/tools');
		const settings = await projectQueries.getAgentSettings(ctx.project.id);

		return {
			...settings,
			readableSources: settings?.readableSources && readableSourcesFromSettings(settings),
			capabilities: {
				sandbox: isSandboxAvailable,
				semanticLayer: ctx.project.path ? extractConfiguredSemanticLayer(ctx.project.path) !== null : false,
			},
		};
	}),

	/** The tag nao_config.yaml declares, which the admin settings cannot change, and the admin's own values to preview one. */
	getSqlQueryTagSettings: adminProtectedProcedure.query(async ({ ctx }) => {
		const projectFolder = ctx.project.path;
		const { groupNames } = await resolveAvailableUserGroupAccess(ctx.project.id, ctx.user.id);
		const previewVariables: SqlQueryTagVariables = {
			user_id: ctx.user.id,
			user_email: ctx.user.email,
			user_groups: groupNames.join(','),
			project_id: ctx.project.id,
			chat_id: crypto.randomUUID(),
			source: 'web',
			database_id: projectFolder ? resolveDefaultDatabaseId(projectFolder) : '',
		};
		return {
			configFile: projectFolder ? extractConfiguredSqlQueryTag(projectFolder) : null,
			previewVariables,
		};
	}),

	updateAgentSettings: adminProtectedProcedure
		.input(
			z.object({
				experimental: z
					.object({
						codemode: z.boolean().optional(),
						sandboxes: z.boolean().optional(),
					})
					.optional(),
				mapEnabled: z.boolean().optional(),
				dbtChartsEnabled: z.boolean().optional(),
				requireConversationFeedback: z.boolean().optional(),
				readableSources: readableSourcesSchema.optional(),
				transcribe: z
					.object({
						enabled: z.boolean().optional(),
						provider: z.string().optional(),
						modelId: z.string().optional(),
					})
					.optional(),
				sql: z
					.object({
						dangerouslyWritePermEnabled: z.boolean().optional(),
						enforceExcludedColumns: z.boolean().optional(),
						queryTag: z
							.object({
								enabled: z.boolean(),
								template: z.string().max(SQL_QUERY_TAG_TEMPLATE_MAX_LENGTH),
								position: z.enum(SQL_QUERY_TAG_POSITIONS),
							})
							.refine((queryTag) => !queryTag.enabled || queryTag.template.trim() !== '', {
								message: 'Write the comment to tag the queries with.',
							})
							.optional(),
					})
					.optional(),
				memoryEnabled: z.boolean().optional(),
				webSearch: z
					.object({
						enabled: z.boolean().optional(),
						mode: z.enum(['provider']).optional(),
					})
					.optional(),
				semanticLayer: z
					.object({
						mode: z.enum(SEMANTIC_LAYER_MODES).optional(),
					})
					.optional(),
				subagent: z
					.object({
						model: llmSelectedModelSchema.nullable().optional(),
					})
					.optional(),
				conversationCost: z
					.object({
						warningUsd: z.number().positive().max(MAX_BUDGET_LIMIT_USD).nullable(),
					})
					.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const existing = (await projectQueries.getAgentSettings(ctx.project.id)) ?? {};
			const merged: AgentSettings = {
				memoryEnabled: input.memoryEnabled ?? existing.memoryEnabled,
				mapEnabled: input.mapEnabled ?? existing.mapEnabled,
				dbtChartsEnabled: input.dbtChartsEnabled ?? existing.dbtChartsEnabled,
				requireConversationFeedback: input.requireConversationFeedback ?? existing.requireConversationFeedback,
				readableSources: input.readableSources ?? existing.readableSources,
				experimental: { ...existing.experimental, ...input.experimental },
				transcribe: { ...existing.transcribe, ...input.transcribe },
				sql: { ...existing.sql, ...input.sql },
				webSearch: { ...existing.webSearch, ...input.webSearch },
				semanticLayer: { ...existing.semanticLayer, ...input.semanticLayer },
				subagent: { ...existing.subagent, ...input.subagent },
				conversationCost: { ...existing.conversationCost, ...input.conversationCost },
			};
			posthog.capture(ctx.user.id, PostHogEvent.ProjectAgentSettingsUpdated, {
				project_id: ctx.project.id,
				transcribe_enabled: merged.transcribe?.enabled,
				transcribe_provider: merged.transcribe?.provider,
				transcribe_model_id: merged.transcribe?.modelId,
				sql_dangerously_write_perm_enabled: merged.sql?.dangerouslyWritePermEnabled,
				sql_enforce_excluded_columns: merged.sql?.enforceExcludedColumns,
				sql_query_tag_enabled: merged.sql?.queryTag?.enabled,
				codemode_enabled: merged.experimental?.codemode,
				map_enabled: merged.mapEnabled,
				dbt_charts_enabled: merged.dbtChartsEnabled,
				memory_enabled: merged.memoryEnabled,
				require_conversation_feedback: merged.requireConversationFeedback,
				web_search_enabled: merged.webSearch?.enabled,
				web_search_mode: merged.webSearch?.mode,
				semantic_layer_mode: merged.semanticLayer?.mode,
			});
			return projectQueries.updateAgentSettings(ctx.project.id, merged);
		}),

	getMemorySettings: projectProtectedProcedure.query(async ({ ctx }) => {
		const memoryEnabled = await projectQueries.getProjectMemoryEnabled(ctx.project.id);
		return { memoryEnabled };
	}),

	getDisplaySettings: projectProtectedProcedure.query(({ ctx }) => projectQueries.getDisplaySettings(ctx.project.id)),

	updateDisplaySettings: adminProtectedProcedure
		.input(
			z.object({
				dateFormat: z
					.object({
						preset: z.enum(DATE_FORMAT_PRESETS),
						customFormat: z.string().trim().max(64).optional(),
					})
					.optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const next = await projectQueries.updateDisplaySettings(ctx.project.id, input);
			posthog.capture(ctx.user.id, PostHogEvent.ProjectDisplaySettingsUpdated, {
				project_id: ctx.project.id,
				date_format_preset: next.dateFormat?.preset,
				date_format_has_custom_pattern: Boolean(next.dateFormat?.customFormat),
			});
			return next;
		}),

	getDefaultModels: projectProtectedProcedure.query(async ({ ctx }) => {
		if (!ctx.project) {
			const empty: DefaultModelsOverview = {
				settings: null,
				availableModels: [],
				chatModel: null,
				builtInDefaults: { chat: null, categories: {} },
			};
			return {
				...empty,
				integrations: [] as IntegrationModel[],
				mcpEndpointEnabled: false,
				mcpSubAgentModel: null as LlmSelectedModel | null,
			};
		}
		const [overview, integrations, mcpEndpoint] = await Promise.all([
			getDefaultModelsOverview(ctx.project.id),
			listIntegrationModels(ctx.project.id),
			mcpEndpointQueries.getMcpEndpointSettings(ctx.project.id),
		]);
		return {
			...overview,
			integrations,
			mcpEndpointEnabled: mcpEndpoint.enabled && mcpEndpoint.subAgentModeEnabled,
			mcpSubAgentModel: mcpEndpoint.subAgentModel ?? null,
		};
	}),

	/** The model new chats start on, for the chat model picker. */
	getDefaultChatModel: projectProtectedProcedure.query(({ ctx }) => {
		if (!ctx.project) {
			return null;
		}
		return getDefaultChatModelForUser(ctx.project.id, ctx.user.id);
	}),

	updateDefaultModels: adminProtectedProcedure
		.input(defaultModelSettingsSchema)
		.mutation(({ ctx, input }) => projectQueries.updateDefaultModelSettings(ctx.project.id, input)),

	resetPinnedChatModels: adminProtectedProcedure.mutation(({ ctx }) =>
		projectQueries.resetPinnedChatModels(ctx.project.id),
	),

	updateIntegrationModel: adminProtectedProcedure
		.input(
			z.object({
				integration: z.enum(MODEL_INTEGRATIONS),
				modelSelection: backgroundModelSelectionSchema.nullable(),
			}),
		)
		.mutation(({ ctx, input }) => updateIntegrationModel(ctx.project.id, input.integration, input.modelSelection)),

	getProjectChats: contextAdminProtectedProcedure
		.input(
			z.object({
				page: z.number().int().min(0).default(0),
				pageSize: z.number().int().min(1).max(100).default(30),
				search: z.string().trim().optional(),
				filters: z
					.array(
						z.object({
							id: z.enum(['userName', 'userRole', 'toolState', 'feedback', 'source']),
							values: z.array(z.string()).default([]),
						}),
					)
					.optional(),
				updatedAtFilter: z
					.union([
						z.object({ mode: z.literal('single'), value: isoDateString }),
						z.object({ mode: z.literal('range'), start: isoDateString, end: isoDateString }),
					])
					.optional(),
				sorting: z
					.array(
						z.object({
							id: z.string(),
							desc: z.boolean().optional(),
						}),
					)
					.optional(),
			}),
		)
		.query(async ({ ctx, input }) => {
			return projectQueries.listProjectChats(ctx.project.id, input);
		}),

	getChatReplay: contextAdminProtectedProcedure
		.input(z.object({ chatId: z.string() }))
		.query(async ({ ctx, input }) => {
			const projectId = await chatQueries.getChatProjectId(input.chatId);
			if (!projectId || projectId !== ctx.project.id) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}

			const [chat, ownerId] = await chatQueries.getChat(input.chatId, {
				includeFeedback: true,
				queryResultPreviews: true,
			});
			if (!chat) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}

			const ownerName = ownerId ? await userQueries.getUserName(ownerId) : null;

			const downvotedMessageIds = (chat.messages ?? [])
				.filter((m) => m.feedback?.vote === 'down')
				.map((m) => m.id);
			const recLinks = await crQueries.getRecommendationLinksForMessages(ctx.project.id, downvotedMessageIds);
			const feedbackRecommendations: Record<
				string,
				{ id: string; title: string; status: (typeof recLinks)[number]['status'] }
			> = {};
			for (const link of recLinks) {
				feedbackRecommendations[link.messageId] ??= {
					id: link.recommendationId,
					title: link.title,
					status: link.status,
				};
			}

			const [assistantModels, resolveModelName] = await Promise.all([
				chatQueries.getAssistantMessageModels(input.chatId),
				getProjectModelNameResolver(ctx.project.id),
			]);
			const messageModels: Record<string, MessageModel> = {};
			for (const { messageId, provider, modelId } of assistantModels) {
				messageModels[messageId] = { provider, modelId, name: resolveModelName(provider, modelId) };
			}

			return {
				...toChatPreview(chat),
				ownerId: ownerId ?? null,
				ownerName,
				chatOwnerId: ownerId ?? null,
				feedbackRecommendations,
				messageModels,
			};
		}),

	getChatReplayContextUsage: contextAdminProtectedProcedure
		.input(z.object({ chatId: z.string() }))
		.query(async ({ ctx, input }): Promise<ContextUsage> => {
			const projectId = await chatQueries.getChatProjectId(input.chatId);
			if (!projectId || projectId !== ctx.project.id) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}

			const ownerId = await chatQueries.getChatOwnerId(input.chatId);
			const model = await chatQueries.getLatestAssistantModel(input.chatId);
			const usage = await getChatContextUsage({
				chatId: input.chatId,
				userId: ownerId ?? ctx.user.id,
				model: model ?? undefined,
				projectId,
				showCostWithoutWarning: true,
			});

			if (!usage) {
				throw new TRPCError({ code: 'NOT_FOUND', message: `Chat with id ${input.chatId} not found.` });
			}

			return usage;
		}),

	getMissingEnvVars: projectProtectedProcedure.query(({ ctx }) => getMissingProjectEnvVars(ctx.project)),

	getEnvVars: adminProtectedProcedure.query(async ({ ctx }) => {
		const [storedVars, warehouseCredentials] = await Promise.all([
			projectQueries.getEnvVars(ctx.project.id),
			getProjectWarehouseCredentialsSummaries(ctx.project.id),
		]);
		const warehouseCredentialNames = new Set(
			warehouseCredentials.flatMap((credentials) => credentials.fields.map((field) => field.name)),
		);
		const requiredVars = (ctx.project.path ? extractRequiredEnvVars(ctx.project.path) : []).filter(
			(name) => !warehouseCredentialNames.has(name),
		);
		return {
			required: requiredVars,
			values: storedVars,
			setFromProcessEnv: getProcessEnvSourcedVarNames(requiredVars, storedVars),
			warehouseCredentials,
		};
	}),

	getWarehouseConfigSummaries: adminProtectedProcedure.query(async ({ ctx }) => {
		assertCloudWarehouseCredentialEditing();
		if (!ctx.project.path) {
			return [];
		}

		const access = await createSafeFileAccess(ctx.project.id, ctx.project.path, ctx.user);
		if (!access.managedRepository) {
			return [];
		}
		const summary = await getWarehouseConfigSummary(ctx.project.id, access);
		if (!summary) {
			return [];
		}

		return summary.connections.map((connection) => ({
			...connection,
			configHash: summary.configHash,
		}));
	}),

	getWarehouseConnectionCapabilities: adminProtectedProcedure.query(async ({ ctx }) => ({
		canCreate: isCloud && (await warehouseProvisioningJobQueries.isConnectMyDataProject(ctx.project.id)),
	})),

	updateWarehouseCredentials: adminProtectedProcedure
		.input(
			z.object({
				connectionName: z.string().trim().min(1).max(200),
				values: z.record(z.string(), z.string().min(1)),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await updateProjectWarehouseCredentials(ctx.project.id, input.connectionName, input.values);
			await reconcileProjectReadiness(ctx.project.id);
			void mcpService.refreshProjectConfig(ctx.project.id);
		}),

	updateGithubContextToken: adminProtectedProcedure
		.input(
			z.object({
				connectionName: z.string().trim().min(1).max(200),
				accessToken: githubFineGrainedAccessTokenSchema.nullable(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await updateProjectGithubContextToken(ctx.project.id, input.connectionName, input.accessToken);
			await reconcileProjectReadiness(ctx.project.id);
			void mcpService.refreshProjectConfig(ctx.project.id);
		}),

	updateWarehouseConnectionCredentials: adminProtectedProcedure
		.input(warehouseConnectionCredentialsUpdateSchema)
		.mutation(async ({ ctx, input }) => {
			assertCloudWarehouseCredentialEditing();
			if (!ctx.project.path) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project has no configured folder.' });
			}

			const access = await createStrictFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			if (!access.managedRepository) {
				throw new TRPCError({
					code: 'FORBIDDEN',
					message: 'Warehouse credentials can only be edited for projects connected through nao.',
				});
			}
			await assertNoProjectSyncWritingFiles(ctx.project.id, ctx.user.id, true);
			await saveWarehouseConnectionCredentials({
				projectId: ctx.project.id,
				access,
				...input,
			});

			if (access.git.status === 'unavailable') {
				await reconcileProjectReadiness(ctx.project.id);
				void mcpService.refreshProjectConfig(ctx.project.id);
			}
		}),

	createWarehouseConnection: cloudBillingAdminProcedure
		.input(
			warehouseCredentialsSchema.extend({
				configHash: z.string().regex(/^[a-f0-9]{64}$/),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			assertCloudWarehouseCredentialEditing();
			await assertConnectMyDataProject(ctx.project.id);

			if (!ctx.project.path) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: 'Project has no configured folder.' });
			}

			const gitContext = await createGitContext(ctx.project.id, ctx.project.path, ctx.user);
			const access = await createStrictFileAccess(ctx.project.id, ctx.project.path, ctx.user);
			await assertNoProjectSyncWritingFiles(ctx.project.id, ctx.user.id, Boolean(access.managedRepository));

			const connectionName = await createWarehouseConnection({
				projectId: ctx.project.id,
				userId: ctx.user.id,
				access,
				...input,
			});
			try {
				const syncRun = await startProjectSync(ctx.project, gitContext);

				return {
					connectionName,
					syncRun: {
						id: syncRun.id,
						status: syncRun.status,
					},
				};
			} catch (error) {
				logger.error('Failed to start project sync after creating warehouse connection', {
					source: 'system',
					context: {
						projectId: ctx.project.id,
						connectionName,
						error: serializeError(error),
					},
				});
				return { connectionName, syncRun: null };
			}
		}),

	updateEnvVars: adminProtectedProcedure
		.input(z.object({ envVars: z.record(z.string(), z.string()) }))
		.mutation(async ({ ctx, input }) => {
			await updateProjectEnvVars(ctx.project.id, input.envVars);
			void mcpService.refreshProjectConfig(ctx.project.id);
		}),

	getMapBoundaries: projectProtectedProcedure.query(async ({ ctx }) => {
		return projectQueries.getCustomBoundaries(ctx.project.id);
	}),

	validateMapBoundaryUrl: adminProtectedProcedure
		.use(limitOutboundFetchesByUser)
		.input(z.object({ url: z.url() }))
		.mutation(async ({ ctx: _ctx, input }) => {
			const text = await safeFetch(input.url);
			const { geojson, propertyKeys, featureCount } = parseAndValidateGeoJson(text);
			return { propertyKeys, featureCount, geojson };
		}),

	addMapBoundary: adminProtectedProcedure
		.use(limitOutboundFetchesByUser)
		.input(
			z
				.object({
					key: z
						.string()
						.trim()
						.min(1)
						.max(64)
						.regex(/^[a-z0-9_]+$/, 'Key must be lowercase letters, digits, or underscores only.'),
					label: z.string().trim().min(1).max(255),
					url: z.url().optional(),
					upload: boundaryUploadSchema.optional(),
					joinProperty: z.string().trim().min(1).max(255),
					regionKeyHint: z.string().trim().min(1).max(500),
					featureCount: z.number().int().nonnegative().optional(),
				})
				.refine((input) => !input.url !== !input.upload, BOUNDARY_SOURCE_MESSAGE),
		)
		.mutation(async ({ ctx, input }) => {
			const source = await storeBoundarySource(ctx.project.id, input);
			try {
				return await projectQueries.addCustomBoundary(ctx.project.id, {
					key: input.key,
					label: input.label,
					...source,
					joinProperty: input.joinProperty,
					regionKeyHint: input.regionKeyHint,
				});
			} catch (error) {
				await deleteBoundaryFile(source.file);
				throw error;
			}
		}),

	updateMapBoundary: adminProtectedProcedure
		.use(limitOutboundFetchesByUser)
		.input(
			z.object({
				key: z.string().trim().min(1),
				newKey: z
					.string()
					.trim()
					.min(1)
					.max(64)
					.regex(/^[a-z0-9_]+$/)
					.optional(),
				label: z.string().trim().min(1).max(255).optional(),
				url: z.url().optional(),
				upload: boundaryUploadSchema.optional(),
				joinProperty: z.string().trim().min(1).max(255).optional(),
				regionKeyHint: z.string().trim().min(1).max(500).optional(),
				featureCount: z.number().int().nonnegative().optional(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			if (input.url && input.upload) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: BOUNDARY_SOURCE_MESSAGE });
			}
			const patch: Partial<CustomBoundarySet> = {};
			if (input.newKey) {
				patch.key = input.newKey;
			}
			if (input.label !== undefined) {
				patch.label = input.label;
			}
			if (input.joinProperty !== undefined) {
				patch.joinProperty = input.joinProperty;
			}
			if (input.regionKeyHint !== undefined) {
				patch.regionKeyHint = input.regionKeyHint;
			}
			const changesSource = input.url !== undefined || input.upload !== undefined;
			if (changesSource) {
				Object.assign(
					patch,
					{ url: undefined, file: undefined },
					await storeBoundarySource(ctx.project.id, input),
				);
			}
			try {
				const { boundaries, previous } = await projectQueries.updateCustomBoundary(
					ctx.project.id,
					input.key,
					patch,
				);
				if (!previous) {
					throw new TRPCError({ code: 'NOT_FOUND', message: `No map boundary with key "${input.key}".` });
				}
				if (changesSource) {
					await deleteBoundaryFile(previous.file);
				}
				return boundaries;
			} catch (error) {
				await deleteBoundaryFile(patch.file);
				throw error;
			}
		}),

	deleteMapBoundary: adminProtectedProcedure
		.input(z.object({ key: z.string().trim().min(1) }))
		.mutation(async ({ ctx, input }) => {
			const { boundaries, previous } = await projectQueries.deleteCustomBoundary(ctx.project.id, input.key);
			await deleteBoundaryFile(previous?.file);
			return boundaries;
		}),
};

async function handleLlmConfigQuery<T>(name: string, operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (isProjectLlmConfigNameUniqueViolation(error)) {
			throw new TRPCError({ code: 'CONFLICT', message: `A credential named '${name}' already exists.` });
		}
		throw error;
	}
}

function isProjectLlmConfigNameUniqueViolation(error: unknown): boolean {
	const databaseError = error instanceof Error && error.cause ? error.cause : error;
	if (!databaseError || typeof databaseError !== 'object') {
		return false;
	}
	const {
		code,
		constraint,
		constraint_name: constraintName,
		errno,
		message,
	} = databaseError as Record<string, unknown>;
	const expectedConstraint = 'project_llm_config_project_name';
	return (
		(code === '23505' && (constraint === expectedConstraint || constraintName === expectedConstraint)) ||
		((code === 'SQLITE_CONSTRAINT_UNIQUE' || errno === 2067) &&
			typeof message === 'string' &&
			message.includes('UNIQUE constraint failed: project_llm_config.project_id, project_llm_config.name'))
	);
}
