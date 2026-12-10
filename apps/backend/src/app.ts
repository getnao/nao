import './instrumentation';

import formbody from '@fastify/formbody';
import multipart from '@fastify/multipart';
import fastifyStatic from '@fastify/static';
import { STORY_FRAME_CORS_HEADERS, STORY_FRAME_ORIGIN, STORY_RUNTIME_PATH } from '@nao/shared/story-app';
import { fastifyTRPCPlugin, FastifyTRPCPluginOptions } from '@trpc/server/adapters/fastify';
import fastify, { FastifyReply, FastifyRequest } from 'fastify';
import fastifyRawBody from 'fastify-raw-body';
import { serializerCompiler, validatorCompiler, ZodTypeProvider } from 'fastify-type-provider-zod';

import { env, isCloud, isCloudBillingEnabled, isCloudWelcomeEmailEnabled } from './env';
import {
	AUTOMATION_JOB_NAME,
	automationHandler,
	interruptRunningAutomations,
	resolveAutomationScope,
} from './handlers/automation.handler';
import { BILLING_LIFECYCLE_JOB_NAME, billingLifecycleHandler } from './handlers/billing-lifecycle.handler';
import {
	CLOUD_TRIAL_PROVISIONING_JOB_NAME,
	cloudTrialProvisioningHandler,
} from './handlers/cloud-trial-provisioning.handler';
import { CLOUD_WELCOME_EMAIL_JOB_NAME, cloudWelcomeEmailHandler } from './handlers/cloud-welcome-email.handler';
import {
	CONTEXT_BRANCH_CLEANUP_JOB_NAME,
	contextBranchCleanupHandler,
} from './handlers/context-branch-cleanup.handler';
import {
	CONTEXT_RECOMMENDATIONS_JOB_NAME,
	contextRecommendationsHandler,
	ensureContextRecommendationsSchedules,
	resolveContextRecommendationsScope,
} from './handlers/context-recommendations.handler';
import {
	INVITATION_CLEANUP_JOB_NAME,
	invitationCleanupHandler,
	runInvitationCleanup,
} from './handlers/invitation-cleanup.handler';
import { LOG_CLEANUP_JOB_NAME, logCleanupHandler, runLogCleanup } from './handlers/log-cleanup.handler';
import {
	MANAGED_CREDIT_LIFECYCLE_JOB_NAME,
	managedCreditLifecycleHandler,
} from './handlers/managed-credit-lifecycle.handler';
import { MCP_QUERY_DATA_CLEANUP_JOB_NAME, mcpQueryDataCleanupHandler } from './handlers/mcp-query-data-cleanup.handler';
import { SIGNUP_REVIEW_SYNC_JOB_NAME, signupReviewSyncHandler } from './handlers/signup-review.handler';
import { STORY_BLOB_CLEANUP_JOB_NAME, storyBlobCleanupHandler } from './handlers/story-blob-cleanup.handler';
import { STORY_COST_CHECK_JOB_NAME, storyCostCheckHandler } from './handlers/story-cost-check.handler';
import {
	resolveStoryDeliveryScope,
	STORY_DELIVERY_JOB_NAME,
	storyDeliveryHandler,
} from './handlers/story-delivery.handler';
import {
	resolveStoryRefreshScope,
	STORY_REFRESH_JOB_NAME,
	storyRefreshHandler,
} from './handlers/story-refresh.handler';
import { STRIPE_WEBHOOK_PROCESS_JOB_NAME, stripeWebhookProcessHandler } from './handlers/stripe-webhook.handler';
import { flushTelemetry, requestTracingEnabled } from './instrumentation';
import { mcpServerRoutes } from './mcp/routes';
import { registerRequestTracing } from './middleware/request-tracing';
import { failInterruptedProjectSyncActivities } from './queries/activity.queries';
import { ensureCloudBillingPolicy } from './queries/billing.queries';
import { checkDatabaseConnection } from './queries/health.queries';
import { ensureOrganizationSetup } from './queries/organization.queries';
import { agentRoutes } from './routes/agent';
import { analyticsRoutes } from './routes/analytics';
import { attachmentRoutes } from './routes/attachment';
import { authRoutes } from './routes/auth';
import { authErrorRedirectRoutes } from './routes/auth-error-redirect';
import { automationWebhookRoutes } from './routes/automation-webhook';
import { backofficeRoutes } from './routes/backoffice';
import { brandingRoutes } from './routes/branding';
import { chartRoutes } from './routes/chart';
import { cliAuthRoutes } from './routes/cli-auth';
import { deployRoutes } from './routes/deploy';
import { discordRoutes } from './routes/discord';
import { embedStoryDownloadRoutes } from './routes/embed-story-download';
import { errorReportRoutes } from './routes/error-report';
import { githubRoutes } from './routes/github';
import { gitlabRoutes } from './routes/gitlab';
import { imageRoutes } from './routes/image';
import { mapBoundariesRoutes } from './routes/map-boundaries';
import { mattermostRoutes } from './routes/mattermost';
import { mcpOAuthRoutes } from './routes/mcp-oauth';
import { notificationUnsubscribeRoutes } from './routes/notification-unsubscribe';
import { onboardingContextFileRoutes } from './routes/onboarding-context-files';
import { slackRoutes } from './routes/slack';
import { ssoRoutes } from './routes/sso';
import { storyThumbnailRoutes } from './routes/story-thumbnail';
import { stripeWebhookRoutes } from './routes/stripe-webhook';
import { teamsRoutes } from './routes/teams';
import { telegramRoutes } from './routes/telegram';
import { testRoutes } from './routes/test';
import { whatsappRoutes } from './routes/whatsapp';
import { reconcileOrganizationSetupGrants } from './services/credit-grant.service';
import { validateCreditTopUpConfiguration } from './services/credit-top-up.service';
import { discordService } from './services/discord';
import { registerEnvLlmConfigsForAllProjects } from './services/env-llm-config.service';
import { ensureSystemExampleProject } from './services/example-project';
import { applyAllProjectGroupsFiles } from './services/groups-config-apply.service';
import { startLicenseHeartbeat } from './services/license.service';
import { logLicenseStatus } from './services/license-startup';
import { reportManagedGithubConfiguration } from './services/managed-github-repository';
import { mattermostService } from './services/mattermost';
import { startWarehouseProvisioningReconciler } from './services/onboarding/warehouse-provisioning';
import { pingLicensesServer } from './services/ping';
import { posthog, PostHogEvent } from './services/posthog';
import { ensureRecurring, registerJob, startScheduler, stopScheduler } from './services/scheduler.service';
import { slackService } from './services/slack';
import { seedSlackConfigFromEnv } from './services/slack-env-seed';
import { validateCloudBillingConfiguration } from './services/stripe.service';
import { startTestRunQueue } from './services/test-runner.service';
import {
	resolveTestScheduleScope,
	runScheduledTests,
	syncAllConfiguredTestSchedules,
	TEST_SCHEDULE_JOB_NAME,
	TEST_SCHEDULE_SYNC_JOB_NAME,
} from './services/test-schedule.service';
import { TrpcRouter, trpcRouter } from './trpc/router';
import { createContext } from './trpc/trpc';
import {
	BudgetExceededError,
	ExampleChatAllowanceExhaustedError,
	HandlerError,
	ManagedCreditsExhaustedError,
	OnboardingChatAllowanceExhaustedError,
} from './utils/error';
import { closeBrowser } from './utils/headless-browser';
import { describeError, logger } from './utils/logger';
import { RateLimitExceededError } from './utils/rate-limiter';
import { drainInFlightRequests, isDraining, trackInFlightRequests } from './utils/request-drain';
import { reportSecuritySignalOfError } from './utils/security-signal';
import { FRONTEND_DEV_ORIGIN, staticRoot } from './utils/static-root';

const isDev = env.MODE !== 'prod';
const HEALTH_PATH = '/api/health';
const HEALTH_DATABASE_TIMEOUT_MS = 2_000;
const BACKOFFICE_LOGS_PATH = '/api/backoffice/logs';
// pino-pretty transport uses worker threads and can't be resolved inside a Bun-compiled binary.
// Unix path: /$bunfs/root/..., Windows path: B:/~BUN/root/...
const isCompiled = typeof Bun !== 'undefined' && /(\$bunfs|~BUN)/.test(Bun.main);

const app = fastify({
	logger:
		isDev && !isCompiled
			? {
					transport: {
						target: 'pino-pretty',
						options: {
							colorize: true,
							ignore: 'pid,hostname',
							translateTime: 'HH:MM:ss',
						},
					},
				}
			: true,
	bodyLimit: 35 * 1024 * 1024, // ~25 MB audio * 4/3 base64 overhead + JSON envelope
	routerOptions: { maxParamLength: 2048 },
	trustProxy: true,
}).withTypeProvider<ZodTypeProvider>();
export type App = typeof app;

// Set the validator and serializer compilers for the Zod type provider
app.setValidatorCompiler(validatorCompiler);
app.setSerializerCompiler(serializerCompiler);

trackInFlightRequests(app);

// Map HandlerError to HTTP status code
app.setErrorHandler((error, request, reply) => {
	const statusCode =
		typeof (error as Record<string, unknown>).statusCode === 'number'
			? (error as Record<string, unknown>).statusCode
			: undefined;
	logger.error(describeError(error), {
		source: 'http',
		userId: request.actorUserId,
		context: { method: request.method, url: request.url, statusCode },
	});
	reportSecuritySignalOfError(error, { userId: request.actorUserId });
	if (error instanceof BudgetExceededError) {
		return reply.status(error.code).send({ error: error.message, code: 'BUDGET_EXCEEDED' });
	}
	if (error instanceof ManagedCreditsExhaustedError) {
		return reply.status(error.code).send({
			error: error.message,
			code: 'MANAGED_CREDITS_EXHAUSTED',
			requiredBalanceMicroUsd: error.requiredBalanceMicroUsd,
		});
	}
	if (error instanceof ExampleChatAllowanceExhaustedError) {
		return reply.status(error.code).send({ error: error.message, code: 'EXAMPLE_CHAT_ALLOWANCE_EXHAUSTED' });
	}
	if (error instanceof OnboardingChatAllowanceExhaustedError) {
		return reply.status(error.code).send({ error: error.message, code: 'ONBOARDING_CHAT_ALLOWANCE_EXHAUSTED' });
	}
	if (error instanceof RateLimitExceededError) {
		reply.header('Retry-After', String(error.retryAfterSeconds));
	}
	if (error instanceof HandlerError) {
		return reply.status(error.code).send({ error: error.message });
	}
	throw error;
});

if (requestTracingEnabled) {
	registerRequestTracing(app, [HEALTH_PATH]);
}

// Log HTTP requests to the database (skip log-polling to avoid self-referential noise)
app.addHook('onResponse', (request, reply, done) => {
	if (
		request.url.includes('log.listLogs') ||
		request.url.startsWith(BACKOFFICE_LOGS_PATH) ||
		request.url === HEALTH_PATH
	) {
		done();
		return;
	}
	if (reply.statusCode >= 400) {
		done();
		return;
	}
	logger.info(`${request.method} ${request.url} ${reply.statusCode}`, {
		source: 'http',
		userId: request.actorUserId,
		context: { method: request.method, url: request.url, statusCode: reply.statusCode, elapsed: reply.elapsedTime },
	});
	done();
});

// Register raw body plugin for Slack signature verification
app.register(fastifyRawBody, {
	field: 'rawBody',
	global: false,
	runFirst: true,
});

// Register formbody plugin for Slack interaction payloads (application/x-www-form-urlencoded)
app.register(formbody);

// Register multipart plugin for file uploads (deploy endpoint)
app.register(multipart, { limits: { fileSize: 100 * 1024 * 1024 } });

// Register tRPC plugin
app.register(fastifyTRPCPlugin, {
	prefix: '/api/trpc',
	trpcOptions: {
		router: trpcRouter,
		createContext,
		onError({ path, error, req }) {
			logger.error(`tRPC error on ${path}: ${describeError(error)}`, {
				source: 'http',
				userId: req.actorUserId,
				context: { path, code: error.code },
			});
			reportSecuritySignalOfError(error, { userId: req.actorUserId, path });
		},
	} satisfies FastifyTRPCPluginOptions<TrpcRouter>['trpcOptions'],
});

app.register(agentRoutes, {
	prefix: '/api/agent',
});

app.register(attachmentRoutes, {
	prefix: '/api/attachments',
});

app.register(onboardingContextFileRoutes, {
	prefix: '/api/onboarding/context-files',
});

app.register(analyticsRoutes, {
	prefix: '/api/analytics',
});

app.register(errorReportRoutes, {
	prefix: '/api/error-reports',
});

app.register(testRoutes, {
	prefix: '/api/test',
});

app.register(cliAuthRoutes, {
	prefix: '/api/cli-auth',
});

app.register(chartRoutes, {
	prefix: '/c',
});

app.register(mapBoundariesRoutes, {
	prefix: '/api/map-boundaries',
});

app.register(imageRoutes, {
	prefix: '/i',
});

app.register(brandingRoutes, {
	prefix: '/branding',
});

app.register(authErrorRedirectRoutes, {
	prefix: '/api',
});

app.register(embedStoryDownloadRoutes, {
	prefix: '/api/embed',
});

app.register(storyThumbnailRoutes, {
	prefix: '/api/stories',
});

app.register(notificationUnsubscribeRoutes, {
	prefix: '/api/notifications',
});

app.register(authRoutes, {
	prefix: '/api',
});

app.register(ssoRoutes, {
	prefix: '/api',
});

app.register(slackRoutes, {
	prefix: '/api/webhooks/slack',
});

app.register(teamsRoutes, {
	prefix: '/api/webhooks/teams',
});

app.register(telegramRoutes, {
	prefix: '/api/webhooks/telegram',
});

app.register(mattermostRoutes, {
	prefix: '/api/webhooks/mattermost',
});

app.register(discordRoutes, {
	prefix: '/api/webhooks/discord',
});

app.register(whatsappRoutes, {
	prefix: '/api/webhooks/whatsapp',
});

if (isCloudBillingEnabled()) {
	app.register(stripeWebhookRoutes, {
		prefix: '/api/billing/stripe/webhook',
	});
}

app.register(deployRoutes, {
	prefix: '/api',
});

if (isCloud && env.NAO_BACKOFFICE_API_KEY) {
	app.register(backofficeRoutes, {
		prefix: '/api/backoffice',
	});
	logger.info('Cloud backoffice API enabled', { source: 'system' });
}

app.register(automationWebhookRoutes, {
	prefix: '/api',
});

app.register(githubRoutes, {
	prefix: '/api/github',
});

app.register(gitlabRoutes, {
	prefix: '/api/gitlab',
});

app.register(mcpOAuthRoutes, {
	prefix: '/api/mcp-oauth',
});

app.register(mcpServerRoutes, {
	prefix: '/mcp',
});

async function sendProtectedResourceMetadata(request: { host: string }, reply: FastifyReply) {
	const { buildProtectedResourceMetadata } = await import('./auth');
	const { isMcpPublicHost, resolveMcpFacingOrigin } = await import('./env');
	const origin = resolveMcpFacingOrigin(request.host);
	const metadata = await buildProtectedResourceMetadata(
		{ resource: `${origin}/mcp` },
		isMcpPublicHost(request.host) ? origin : undefined,
	);
	reply
		.status(200)
		.header('Content-Type', 'application/json')
		.header('Cache-Control', 'public, max-age=15, stale-while-revalidate=15, stale-if-error=86400')
		.send(metadata);
}

// RFC 9728 path-aware discovery for the bare and project-scoped MCP URLs, plus the root fallback.
app.get('/.well-known/oauth-protected-resource', sendProtectedResourceMetadata);
app.get('/.well-known/oauth-protected-resource/mcp', sendProtectedResourceMetadata);
app.get('/.well-known/oauth-protected-resource/mcp/:projectId', sendProtectedResourceMetadata);

async function relayWebResponse(
	handler: (req: Request) => Promise<Response>,
	request: { url: string; host: string; headers: Record<string, string | string[] | undefined> },
	reply: FastifyReply,
	transform?: (body: string) => string,
) {
	const url = new URL(request.url, env.BETTER_AUTH_URL);
	const { convertHeaders } = await import('./utils/utils');
	const response = await handler(new Request(url, { method: 'GET', headers: convertHeaders(request.headers) }));
	reply.status(response.status);
	response.headers.forEach((value, key) => {
		// A transformed body has a different length; let Fastify compute it.
		if (!(transform && key.toLowerCase() === 'content-length')) {
			reply.header(key, value);
		}
	});
	const body = await response.text();
	reply.send(transform ? transform(body) : body);
}

/**
 * On the public MCP host, rebase the discovery document onto that host (see
 * `rewriteAuthServerMetadataForPublicHost`). Other hosts get it unchanged.
 */
async function publicHostMetadataTransform(requestHost: string): Promise<((body: string) => string) | undefined> {
	const { isMcpPublicHost, resolveMcpFacingOrigin } = await import('./env');
	if (!isMcpPublicHost(requestHost)) {
		return undefined;
	}
	const { rewriteAuthServerMetadataForPublicHost } = await import('./mcp/public-auth-metadata');
	const publicOrigin = resolveMcpFacingOrigin(requestHost);
	return (body) => {
		try {
			const metadata = JSON.parse(body) as Record<string, unknown>;
			const rewritten = rewriteAuthServerMetadataForPublicHost(metadata, {
				uiOrigin: env.BETTER_AUTH_URL,
				publicOrigin,
			});
			return JSON.stringify(rewritten);
		} catch {
			return body;
		}
	};
}

async function relayAuthServerMetadata(request: Parameters<typeof relayWebResponse>[1], reply: FastifyReply) {
	const { getAuthServerMetadataHandler } = await import('./auth');
	const handler = await getAuthServerMetadataHandler();
	await relayWebResponse(handler, request, reply, await publicHostMetadataTransform(request.host));
}

async function relayOpenIdConfigMetadata(request: Parameters<typeof relayWebResponse>[1], reply: FastifyReply) {
	const { getOpenIdConfigMetadataHandler } = await import('./auth');
	const handler = await getOpenIdConfigMetadataHandler();
	await relayWebResponse(handler, request, reply, await publicHostMetadataTransform(request.host));
}

app.get('/.well-known/oauth-authorization-server/api/auth', relayAuthServerMetadata);
app.get('/.well-known/openid-configuration/api/auth', relayOpenIdConfigMetadata);
app.get('/api/auth/.well-known/openid-configuration', relayOpenIdConfigMetadata);
app.get('/.well-known/oauth-authorization-server', relayAuthServerMetadata);
app.get('/.well-known/openid-configuration', relayOpenIdConfigMetadata);

app.get('/.well-known/openai-apps-challenge', async (_request, reply) => {
	if (!env.OPENAI_APPS_CHALLENGE_TOKEN) {
		return reply.status(404).send();
	}

	return reply
		.header('Content-Type', 'text/plain; charset=utf-8')
		.header('Cache-Control', 'no-store')
		.send(env.OPENAI_APPS_CHALLENGE_TOKEN);
});

/**
 * Tests the API connection
 */
app.get('/api', async () => {
	return 'Welcome to the API!';
});

app.get(HEALTH_PATH, { logLevel: 'silent' }, async (_request, reply) => {
	if (isDraining()) {
		return reply.status(503).send({ status: 'draining' });
	}
	if (!(await checkDatabaseConnection(HEALTH_DATABASE_TIMEOUT_MS))) {
		return reply.status(503).send({ status: 'database_unavailable' });
	}
	return { status: 'ok' };
});

const isReservedBackendPath = (url: string) => {
	const pathname = url.split('?', 1)[0];
	return (
		pathname === '/api' ||
		pathname.startsWith('/api/') ||
		pathname === '/c' ||
		pathname.startsWith('/c/') ||
		pathname === '/i' ||
		pathname.startsWith('/i/') ||
		pathname === '/branding' ||
		pathname.startsWith('/branding/') ||
		pathname === '/mcp' ||
		pathname.startsWith('/mcp/') ||
		pathname.startsWith('/.well-known/')
	);
};

/** Hashed build chunks must 404 when missing (e.g. after a deploy) rather than fall back to index.html. */
const isBuiltAssetPath = (url: string) => url.startsWith('/assets/');
/** Vite names every built asset after its content hash, so a cached copy never goes stale. */
const BUILT_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';

console.log('Static root:', staticRoot || 'Not found (API-only mode)');

/** Only the sandboxed custom-story frame (opaque origin) gets CORS access, and only to the story runtime modules. */
const isStoryFrameRuntimeRequest = (request: FastifyRequest) =>
	request.headers.origin === STORY_FRAME_ORIGIN && request.url.startsWith(`${STORY_RUNTIME_PATH}/`);

app.addHook('onRequest', async (request, reply) => {
	if (isStoryFrameRuntimeRequest(request)) {
		reply.headers(STORY_FRAME_CORS_HEADERS);
	}
});

app.options(`${STORY_RUNTIME_PATH}/*`, (_request, reply) => {
	reply.header('Access-Control-Allow-Methods', 'GET, HEAD').status(204).send();
});

if (staticRoot) {
	app.register(fastifyStatic, {
		root: staticRoot,
		prefix: '/',
		wildcard: false,
		setHeaders: (reply) => {
			if (isBuiltAssetPath(reply.request.url)) {
				reply.header('cache-control', BUILT_ASSET_CACHE_CONTROL);
			}
		},
	});
}

// SPA fallback: serve index.html for all non-API routes.
// In dev mode without a built frontend, redirect to the Vite dev server.
app.setNotFoundHandler((request, reply) => {
	if (isReservedBackendPath(request.url) || isBuiltAssetPath(request.url)) {
		reply.status(404).send({ error: 'Not found' });
	} else if (staticRoot) {
		reply.sendFile('index.html');
	} else if (isDev) {
		reply.redirect(`${FRONTEND_DEV_ORIGIN}${request.url}`);
	} else {
		reply.status(404).send({ error: 'Not found' });
	}
});

export const startServer = async (opts: { port: number; host: string }) => {
	await ensureCloudBillingPolicy();
	if (isCloud) {
		if (isCloudBillingEnabled()) {
			await Promise.all([validateCloudBillingConfiguration(), validateCreditTopUpConfiguration()]);
		}
		try {
			await ensureSystemExampleProject();
		} catch (err) {
			logger.error(
				`Failed to ensure system example project: ${err instanceof Error ? err.message : String(err)}`,
				{
					source: 'system',
				},
			);
		}
	} else {
		await ensureOrganizationSetup();
	}
	const registeredEnvLlmConfigs = await registerEnvLlmConfigsForAllProjects();
	if (registeredEnvLlmConfigs > 0) {
		logger.info(`Registered ${registeredEnvLlmConfigs} environment-backed LLM credentials`, {
			source: 'system',
		});
	}
	await logLicenseStatus();
	await applyAllProjectGroupsFiles();
	await reconcileOrganizationSetupGrants();

	void runLogCleanup().catch((err) => {
		logger.error(`Log cleanup failed: ${err instanceof Error ? err.message : String(err)}`, { source: 'system' });
	});
	void runInvitationCleanup().catch((err) => {
		logger.error(`Invitation cleanup failed: ${err instanceof Error ? err.message : String(err)}`, {
			source: 'system',
		});
	});

	registerJob(LOG_CLEANUP_JOB_NAME, logCleanupHandler);
	await ensureRecurring({ name: LOG_CLEANUP_JOB_NAME, cron: '0 3 * * *', uniqueKey: LOG_CLEANUP_JOB_NAME });

	registerJob(INVITATION_CLEANUP_JOB_NAME, invitationCleanupHandler);
	await ensureRecurring({
		name: INVITATION_CLEANUP_JOB_NAME,
		cron: '0 3 * * *',
		uniqueKey: INVITATION_CLEANUP_JOB_NAME,
	});

	registerJob(AUTOMATION_JOB_NAME, automationHandler, { resolveScope: resolveAutomationScope });
	registerJob(STORY_REFRESH_JOB_NAME, storyRefreshHandler, { resolveScope: resolveStoryRefreshScope });
	registerJob(STORY_DELIVERY_JOB_NAME, storyDeliveryHandler, { resolveScope: resolveStoryDeliveryScope });
	registerJob(TEST_SCHEDULE_JOB_NAME, runScheduledTests, { resolveScope: resolveTestScheduleScope });
	registerJob(TEST_SCHEDULE_SYNC_JOB_NAME, syncAllConfiguredTestSchedules);
	await ensureRecurring({
		name: TEST_SCHEDULE_SYNC_JOB_NAME,
		cron: '*/15 * * * *',
		uniqueKey: TEST_SCHEDULE_SYNC_JOB_NAME,
	});
	if (isCloud) {
		registerJob(MANAGED_CREDIT_LIFECYCLE_JOB_NAME, managedCreditLifecycleHandler);
		await ensureRecurring({
			name: MANAGED_CREDIT_LIFECYCLE_JOB_NAME,
			cron: '15 * * * *',
			uniqueKey: MANAGED_CREDIT_LIFECYCLE_JOB_NAME,
		});
	}
	registerJob(SIGNUP_REVIEW_SYNC_JOB_NAME, signupReviewSyncHandler);
	await ensureRecurring({
		name: SIGNUP_REVIEW_SYNC_JOB_NAME,
		cron: '* * * * *',
		uniqueKey: SIGNUP_REVIEW_SYNC_JOB_NAME,
	});
	if (isCloudBillingEnabled()) {
		// Process accepted webhooks in the background so Stripe receives an immediate response.
		registerJob(STRIPE_WEBHOOK_PROCESS_JOB_NAME, stripeWebhookProcessHandler);
		registerJob(BILLING_LIFECYCLE_JOB_NAME, billingLifecycleHandler);
		registerJob(CLOUD_TRIAL_PROVISIONING_JOB_NAME, cloudTrialProvisioningHandler);
		await ensureRecurring({
			name: BILLING_LIFECYCLE_JOB_NAME,
			cron: '0 * * * *',
			uniqueKey: BILLING_LIFECYCLE_JOB_NAME,
		});
	}
	if (isCloudWelcomeEmailEnabled()) {
		registerJob(CLOUD_WELCOME_EMAIL_JOB_NAME, cloudWelcomeEmailHandler);
	}

	registerJob(MCP_QUERY_DATA_CLEANUP_JOB_NAME, mcpQueryDataCleanupHandler);
	await ensureRecurring({
		name: MCP_QUERY_DATA_CLEANUP_JOB_NAME,
		cron: '0 4 * * *',
		uniqueKey: MCP_QUERY_DATA_CLEANUP_JOB_NAME,
	});

	registerJob(STORY_BLOB_CLEANUP_JOB_NAME, storyBlobCleanupHandler);
	await ensureRecurring({
		name: STORY_BLOB_CLEANUP_JOB_NAME,
		cron: '30 4 * * *',
		uniqueKey: STORY_BLOB_CLEANUP_JOB_NAME,
	});

	registerJob(STORY_COST_CHECK_JOB_NAME, storyCostCheckHandler);
	await ensureRecurring({
		name: STORY_COST_CHECK_JOB_NAME,
		cron: '5 * * * *',
		uniqueKey: STORY_COST_CHECK_JOB_NAME,
	});

	registerJob(CONTEXT_BRANCH_CLEANUP_JOB_NAME, contextBranchCleanupHandler);
	await ensureRecurring({
		name: CONTEXT_BRANCH_CLEANUP_JOB_NAME,
		cron: '0 5 * * *',
		uniqueKey: CONTEXT_BRANCH_CLEANUP_JOB_NAME,
	});

	if (env.BETA_CONTEXT_RECOMMENDATIONS_ENABLED) {
		registerJob(CONTEXT_RECOMMENDATIONS_JOB_NAME, contextRecommendationsHandler, {
			resolveScope: resolveContextRecommendationsScope,
		});
		try {
			await ensureContextRecommendationsSchedules();
		} catch (err) {
			logger.error(
				`Failed to register context recommendations schedules: ${err instanceof Error ? err.message : String(err)}`,
				{ source: 'system' },
			);
		}
	}

	startScheduler();
	const stopTestRunQueue = startTestRunQueue();
	await startLicenseHeartbeat();
	await failInterruptedProjectSyncActivities().catch((error) => {
		logger.error(`Failed to close interrupted project syncs: ${describeError(error)}`, { source: 'system' });
	});

	const address = await app.listen({ host: opts.host, port: opts.port });
	app.log.info(`Server is running on ${address}`);
	startWarehouseProvisioningReconciler();
	void reportManagedGithubConfiguration();

	void pingLicensesServer();
	void seedSlackConfigFromEnv().then(() => slackService.startSocketModeForAllProjects());
	void mattermostService.startForAllProjects();
	void discordService.startForAllProjects();

	posthog.capture(undefined, PostHogEvent.ServerStarted, { ...opts, address });

	const handleShutdown = async () => {
		await interruptRunningAutomations();
		await closeBrowser();
		await flushTelemetry();
		await posthog.shutdown();
		process.exit(0);
	};

	const handleGracefulShutdown = async () => {
		if (isDraining()) {
			return;
		}
		void stopScheduler();
		void stopTestRunQueue();
		await drainInFlightRequests(env.SHUTDOWN_DRAIN_DELAY_MS);
		await handleShutdown();
	};

	// SIGINT (Ctrl-C) skips draining so stopping a dev server with an open stream stays instant.
	process.on('SIGINT', handleShutdown);
	process.on('SIGTERM', handleGracefulShutdown);
};

export default app;
