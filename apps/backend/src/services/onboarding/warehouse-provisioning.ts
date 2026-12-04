import { spawn } from 'node:child_process';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';

import type { generateOnboardingRules as generateOnboardingRulesTool } from '@nao/shared/tools';
import type { LlmSelectedModel } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { Effect } from 'effect';
import yaml from 'js-yaml';
import { z } from 'zod/v4';

import type { DBWarehouseProvisioningJob, NewWarehouseProvisioningJob } from '../../db/abstractSchema';
import { env, isCloud } from '../../env';
import { contextRecommendationsJobUniqueKey } from '../../handlers/context-recommendations.handler';
import * as warehouseConnectionCheckQueries from '../../queries/onboarding/warehouse-connection-check.queries';
import * as warehouseProvisioningJobQueries from '../../queries/onboarding/warehouse-provisioning-job.queries';
import * as projectQueries from '../../queries/project.queries';
import * as scheduledJobQueries from '../../queries/scheduled-job.queries';
import {
	type ConfluenceContextSource,
	confluenceContextSourceSchema,
	confluenceContextValidationResultSchema,
	type GithubRepositoryContextSource,
	githubRepositoryContextSourceSchema,
	type NotionContextSource,
	notionContextSourceSchema,
	notionContextValidationResultSchema,
	type OnboardingContextSources,
	onboardingContextSourcesSchema,
	type OnboardingWarehouseState,
	type WarehouseConnectionCheckOutcome,
	type WarehouseProvisioningBusinessContext,
	type WarehouseProvisioningStatus,
	type WarehouseProvisioningWarning,
	type WarehouseSetup,
	type WarehouseSetupOutcome,
	type WarehouseTableSelection,
	warehouseTableSelectionSchema,
	type WarehouseValidationResult,
	warehouseValidationResultSchema,
} from '../../types/onboarding/warehouse-provisioning';
import {
	type ProjectWarehouseCredentials,
	warehouseConnectionCredentialsSchema,
	warehouseCredentialsSchema,
	type WarehouseProvider,
} from '../../types/warehouse';
import { fromPromise, repeatInBackground, runEffect, withHeartbeat } from '../../utils/effect-runtime';
import { decryptSecret, encryptSecret } from '../../utils/encryption';
import { describeError, logger, serializeError } from '../../utils/logger';
import { extractConfiguredDatabases } from '../../utils/nao-config';
import { createWarehouseLogRedactor, type WarehouseLogRedactor } from '../../utils/onboarding/warehouse-setup';
import { assertSafeHost } from '../../utils/safe-fetch';
import { authenticatedRepoUrl, validateRepositoryBranch } from '../github';
import {
	deleteManagedGithubRepository,
	getManagedGithubRepositoryFullName,
	ManagedGithubConfigurationError,
	provisionManagedGithubRepository,
} from '../managed-github-repository';
import { reconcileProjectReadiness } from '../project.service';
import { createNewProject, createTempProjectDir } from '../project-import.service';
import { ONBOARDING_GITHUB_REPOSITORY_URL_ENV, saveProjectWarehouseEnvVars } from '../warehouse-credentials';
import { generateOnboardingRules } from './onboarding-rules';
import { cleanupWarehouseContextFiles, restoreWarehouseContextFiles } from './warehouse-context-files';

const PREPARE_TIMEOUT_MS = 30_000;
const INIT_TIMEOUT_MS = 15 * 60_000;
const DEBUG_TIMEOUT_MS = 5 * 60_000;
const COMMAND_OUTPUT_LIMIT = 8000;
const COMMAND_LOG_UPDATE_MS = 300;
const COMMAND_CANCELLATION_CHECK_MS = 5_000;
const ANSI_ESCAPE_PATTERN = new RegExp(`${String.fromCharCode(27)}\\[[0-?]*[ -/]*[@-~]`, 'g');
const JOB_LEASE_MS = 5 * 60_000;
const JOB_HEARTBEAT_MS = 30_000;
const JOB_RECONCILIATION_MS = 60_000;
const FAILED_CREDENTIALS_RETENTION_MS = 60 * 60_000;
const SETUP_WAIT_TIMEOUT_MS = 5 * 60_000;
const SETUP_WAIT_POLL_MS = 2_000;
const AGENT_LOGS_LIMIT = 4000;
const ERROR_DETAIL_LIMIT = 8000;
const FAILURE_CAUSE_LIMIT = 1500;
const MAX_JOB_ATTEMPTS = 5;
const NOTION_API_KEY_ENV = 'NAO_ONBOARDING_NOTION_API_KEY';
const CONFLUENCE_API_TOKEN_ENV = 'NAO_ONBOARDING_CONFLUENCE_API_TOKEN';
const SETUP_IN_PROGRESS_MESSAGE = 'A warehouse connection is already being set up.';
const SETUP_CANCELLED_MESSAGE = 'The warehouse setup was cancelled because the onboarding was restarted.';
const FINALIZATION_FAILED_MESSAGE = 'Project setup could not be completed. Please try again.';
const PUBLISHING_FAILED_MESSAGE =
	'Your warehouse connection works, but nao could not save the project. Your connection details are not the problem. Please try again in a few minutes.';
const PUBLISHING_MISCONFIGURED_MESSAGE =
	"Your warehouse connection works, but nao could not save the project because of a configuration problem on nao's side. Your connection details are not the problem. Contact the nao team: a retry will fail until they fix it.";
const WORKER_ID = `${os.hostname()}:${process.pid}:${crypto.randomUUID()}`;
const PROVISIONING_STATUSES: WarehouseProvisioningStatus[] = [
	'queued',
	'initializing',
	'debugging',
	'syncing',
	'registering',
];
const FINALIZATION_STATUSES: WarehouseProvisioningStatus[] = ['finalizing', 'publishing'];
const RECOVERABLE_STATUSES: WarehouseProvisioningStatus[] = [
	...PROVISIONING_STATUSES,
	'awaiting_sources',
	'awaiting_context',
	...FINALIZATION_STATUSES,
];
const COMMAND_STATUSES: WarehouseProvisioningStatus[] = ['initializing', 'debugging', 'syncing'];
const COMMAND_FAILURE_PATTERN = /^nao (init|debug|sync) (failed|timed out)\b/i;

interface CommandLogs {
	redactor: WarehouseLogRedactor;
	publish: (logs: string) => Promise<unknown>;
	assertNotCancelled: () => Promise<void>;
}

const preparedWarehouseSchema = z.object({
	database_config: z.record(z.string(), z.unknown()),
	env_vars: z.record(z.string(), z.string()),
});

const preparationErrorSchema = z.object({
	detail: z.union([
		z.string(),
		z.object({
			code: z.literal('invalid_warehouse_credentials'),
			fields: z.array(z.string()),
		}),
	]),
});

const warehouseValidationErrorSchema = z.object({
	detail: z.union([
		z.string(),
		z.object({
			code: z.enum(['invalid_warehouse_credentials', 'warehouse_connection_failed']),
			fields: z.array(z.string()),
		}),
	]),
});

const contextValidationErrorSchema = z.object({
	detail: z.string(),
});

const WAREHOUSE_CREDENTIAL_LABELS: Record<string, string> = {
	access_token: 'Access Token',
	account_id: 'Account ID',
	aws_access_key_id: 'AWS Access Key ID',
	aws_secret_access_key: 'AWS Secret Access Key',
	aws_session_token: 'AWS Session Token',
	catalog: 'Catalog',
	client_id: 'Client ID',
	client_secret: 'Client Secret',
	credentials_json: 'Service Account JSON',
	database: 'Database Name',
	dataset_id: 'Dataset ID',
	host: 'Host',
	http_path: 'HTTP Path',
	http_scheme: 'HTTP Scheme',
	location: 'Location',
	passphrase: 'Private Key Passphrase',
	password: 'Password',
	port: 'Port',
	private_key: 'Private Key',
	project_id: 'GCP Project ID',
	protocol: 'Protocol',
	region_name: 'AWS Region',
	s3_staging_dir: 'S3 Staging Directory',
	schema_name: 'Schema Name',
	server_hostname: 'Server Hostname',
	tenant_id: 'Tenant ID',
	token: 'Access Token',
	user: 'Username',
	username: 'Username',
	role: 'Role',
};

const persistedCredentialsSchema = z.discriminatedUnion('version', [
	z.object({
		version: z.literal(1),
		credentials: warehouseConnectionCredentialsSchema,
	}),
	z.object({
		version: z.literal(2),
		credentials: warehouseConnectionCredentialsSchema,
		tableSelection: warehouseTableSelectionSchema,
	}),
	z.object({
		version: z.literal(3),
		contextSources: onboardingContextSourcesSchema,
		credentials: warehouseConnectionCredentialsSchema,
		tableSelection: warehouseTableSelectionSchema,
	}),
]);

class WarehousePreparationError extends Error {}

class WarehouseSetupCancelledError extends Error {
	constructor() {
		super(SETUP_CANCELLED_MESSAGE);
	}
}

class WarehouseValidationError extends Error {
	constructor(
		message: string,
		readonly outcome: Exclude<WarehouseConnectionCheckOutcome, 'ok'>,
	) {
		super(message);
	}
}

export async function validateWarehouseCredentials(
	userId: string,
	input: ProjectWarehouseCredentials,
): Promise<WarehouseValidationResult> {
	const connection = warehouseCredentialsSchema.parse(input);
	try {
		const hostRefusal = await findWarehouseHostRefusal(connection);
		if (hostRefusal) {
			throw new WarehouseValidationError(hostRefusal, 'connection_error');
		}
		const result = await requestWarehouseValidation(connection);
		await recordConnectionCheck(userId, connection.provider, 'ok');
		return result;
	} catch (error) {
		if (error instanceof WarehouseValidationError) {
			await recordConnectionCheck(userId, connection.provider, error.outcome, error.message);
			throw new TRPCError({ code: 'BAD_REQUEST', message: error.message });
		}
		await recordConnectionCheck(
			userId,
			connection.provider,
			'connection_error',
			'The connection could not be checked because the validation service failed.',
		);
		throw error;
	}
}

async function requestWarehouseValidation(connection: ProjectWarehouseCredentials): Promise<WarehouseValidationResult> {
	let response: Response;
	try {
		response = await fetch(`http://localhost:${env.FASTAPI_PORT}/warehouse/validate`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
			},
			body: JSON.stringify({
				provider: connection.provider,
				credentials: normalizeWarehouseCredentials(connection.provider, connection.credentials),
			}),
			signal: AbortSignal.timeout(120_000),
		});
	} catch (error) {
		if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
			throw new WarehouseValidationError(
				'The warehouse connection timed out. Check the host and port, then try again.',
				'connection_error',
			);
		}
		throw error;
	}

	if (!response.ok) {
		const body = warehouseValidationErrorSchema.safeParse(await response.json().catch(() => null));
		const detail = body.success && typeof body.data.detail !== 'string' ? body.data.detail : null;
		const fields = detail ? [...new Set(detail.fields.map(getWarehouseCredentialLabel))] : [];
		throw new WarehouseValidationError(
			fields.length > 0
				? `Could not connect. Check ${new Intl.ListFormat('en', { type: 'conjunction' }).format(fields)}.`
				: 'The warehouse rejected these credentials. Check them and try again.',
			detail?.code === 'invalid_warehouse_credentials' ? 'missing_credentials' : 'connection_error',
		);
	}

	return warehouseValidationResultSchema.parse(await response.json());
}

export async function validateNotionContext(input: NotionContextSource) {
	const notion = notionContextSourceSchema.parse(input);
	let response: Response;
	try {
		response = await fetch(`http://localhost:${env.FASTAPI_PORT}/context/notion/validate`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
			},
			body: JSON.stringify({
				api_key: notion.apiKey,
				pages: notion.pages,
			}),
			signal: AbortSignal.timeout(120_000),
		});
	} catch (error) {
		if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: 'Notion validation timed out. Check the page URLs and try again.',
			});
		}
		throw error;
	}

	if (!response.ok) {
		const body = contextValidationErrorSchema.safeParse(await response.json().catch(() => null));
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: body.success
				? body.data.detail
				: 'Could not access these Notion pages. Check the integration token and page sharing.',
		});
	}

	return notionContextValidationResultSchema.parse(await response.json());
}

export async function validateConfluenceContext(input: ConfluenceContextSource) {
	const confluence = confluenceContextSourceSchema.parse(input);
	let response: Response;
	try {
		response = await fetch(`http://localhost:${env.FASTAPI_PORT}/context/confluence/validate`, {
			method: 'POST',
			headers: {
				'Content-Type': 'application/json',
				'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
			},
			body: JSON.stringify({
				base_url: confluence.baseUrl,
				email: confluence.email,
				api_token: confluence.apiToken,
				pages: confluence.pages,
			}),
			signal: AbortSignal.timeout(120_000),
		});
	} catch (error) {
		if (error instanceof Error && (error.name === 'TimeoutError' || error.name === 'AbortError')) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: 'Confluence validation timed out. Check the site URL and try again.',
			});
		}
		throw error;
	}

	if (!response.ok) {
		const body = contextValidationErrorSchema.safeParse(await response.json().catch(() => null));
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: body.success
				? body.data.detail
				: 'Could not access these Confluence pages. Check the site URL, email, API token, and permissions.',
		});
	}

	return confluenceContextValidationResultSchema.parse(await response.json());
}

export async function validateGithubContext(input: GithubRepositoryContextSource): Promise<{ valid: true }> {
	const github = githubRepositoryContextSourceSchema.parse(input);

	try {
		await validateRepositoryBranch(github.accessToken, github.repoFullName, github.branch);
	} catch {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'Could not access this repository and branch. Check the token and its Contents permission.',
		});
	}

	return { valid: true };
}

/** The onboarding funnel reads these checks; failing to record one must not block the user. */
async function recordConnectionCheck(
	userId: string,
	provider: WarehouseProvider,
	outcome: WarehouseConnectionCheckOutcome,
	error?: string,
): Promise<void> {
	try {
		await warehouseConnectionCheckQueries.createWarehouseConnectionCheck({ userId, provider, outcome, error });
	} catch (recordError) {
		logger.error('Could not record warehouse connection check', {
			source: 'system',
			context: { error: serializeError(recordError) },
		});
	}
}

function getWarehouseCredentialLabel(fieldPath: string): string {
	for (const field of fieldPath.split('.')) {
		const label = WAREHOUSE_CREDENTIAL_LABELS[field];
		if (label) {
			return label;
		}
	}
	return fieldPath.split('.').at(-1)?.replaceAll('_', ' ') ?? fieldPath;
}

async function prepareWarehouseConfig(provider: WarehouseProvider, credentials: object) {
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/warehouse/prepare`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET,
		},
		body: JSON.stringify({
			provider,
			credentials: normalizeWarehouseCredentials(provider, credentials),
		}),
		signal: AbortSignal.timeout(PREPARE_TIMEOUT_MS),
	});

	if (!response.ok) {
		const body = preparationErrorSchema.safeParse(await response.json().catch(() => null));
		if (body.success && typeof body.data.detail !== 'string') {
			const fields = body.data.detail.fields
				.map((field) => field.split('.').at(-1)?.replaceAll('_', ' ') ?? field)
				.join(', ');
			throw new WarehousePreparationError(
				fields ? `Some connection details are invalid: ${fields}.` : 'Some connection details are invalid.',
			);
		}
		throw new WarehousePreparationError('Some connection details are missing or invalid.');
	}

	return preparedWarehouseSchema.parse(await response.json());
}

const WAREHOUSE_HOST_FIELDS = ['host', 'server_hostname'];
const SSH_TUNNEL_PROVIDERS = new Set<WarehouseProvider>(['redshift', 'postgres', 'mysql', 'mssql']);
const BARE_HOST_NAME_PATTERN = /^[a-z0-9]([a-z0-9._-]*[a-z0-9])?$/i;

/**
 * nao Cloud must reach either the warehouse or its SSH bastion over the public internet. Hosts must be written as
 * bare names or addresses: a port, a path or connection-string syntax could make the connector reach another host
 * than the one checked here. A self-hosted instance is left free to reach hosts on its private network.
 */
async function findWarehouseHostRefusal({
	provider,
	credentials,
}: ProjectWarehouseCredentials): Promise<string | null> {
	if (!isCloud) {
		return null;
	}
	const normalized = normalizeWarehouseCredentials(provider, credentials);
	if (SSH_TUNNEL_PROVIDERS.has(provider) && isRecord(normalized.ssh_tunnel)) {
		const host = normalized.ssh_tunnel.ssh_host;
		if (!(await isPublicBareHost(host))) {
			return `nao cannot connect to "${String(host)}": enter only the public host name or address of the SSH bastion.`;
		}
		return null;
	}
	for (const field of WAREHOUSE_HOST_FIELDS) {
		const host = normalized[field];
		if (host === undefined || host === null || host === '') {
			continue;
		}
		if (!(await isPublicBareHost(host))) {
			return `nao cannot connect to "${String(host)}": enter only the public host name or address of the warehouse.`;
		}
	}
	return null;
}

async function isPublicBareHost(host: unknown): Promise<boolean> {
	if (typeof host !== 'string' || !(BARE_HOST_NAME_PATTERN.test(host) || net.isIPv6(host))) {
		return false;
	}
	return assertSafeHost(host).then(
		() => true,
		() => false,
	);
}

function normalizeWarehouseCredentials(provider: WarehouseProvider, credentials: object): Record<string, unknown> {
	const normalized = toSnakeCaseRecord(credentials);

	if (SSH_TUNNEL_PROVIDERS.has(provider) && isRecord(normalized.ssh_tunnel)) {
		normalized.ssh_tunnel = toSnakeCaseRecord(normalized.ssh_tunnel);
	}

	return normalized;
}

function toSnakeCaseRecord(values: object): Record<string, unknown> {
	return Object.fromEntries(
		Object.entries(values).map(([key, value]) => [
			key.replace(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`),
			value,
		]),
	);
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

type StartWarehouseProvisioningInput = {
	userId: string;
	orgId: string;
	projectName: string;
	onboardingChatId?: string;
	tableSelection?: WarehouseTableSelection;
} & ProjectWarehouseCredentials;

type ProvisionWarehouseInput = StartWarehouseProvisioningInput & {
	contextSources: OnboardingContextSources;
	tableSelection: WarehouseTableSelection;
};

type PersistedWarehouseSetup = Pick<
	ProvisionWarehouseInput,
	'provider' | 'credentials' | 'contextSources' | 'tableSelection'
>;

type WarehouseProvisioningFinalization = {
	businessContext: generateOnboardingRulesTool.Input['businessContext'];
	modelSelection?: LlmSelectedModel;
	modelProjectId: string;
};

type PublicWarehouseProvisioningJob = Pick<
	DBWarehouseProvisioningJob,
	'id' | 'provider' | 'status' | 'failedStatus' | 'projectId' | 'projectName' | 'logs' | 'error' | 'warnings'
> & {
	cause: string | null;
	businessContextProvided: boolean;
	canRetry: boolean;
};

type WarehouseSetupWaitResult = {
	outcome: WarehouseSetupOutcome;
	setup: WarehouseSetup | null;
};

export async function startWarehouseProvisioning(
	input: StartWarehouseProvisioningInput,
): Promise<{ jobId: string; status: 'queued' }> {
	await assertNoWarehouseSetupInProgress(input.userId);

	const connection = warehouseCredentialsSchema.parse({
		provider: input.provider,
		credentials: input.credentials,
	});
	const setup: PersistedWarehouseSetup = {
		contextSources: {},
		tableSelection: warehouseTableSelectionSchema.parse(input.tableSelection ?? { mode: 'all' }),
		...connection,
	};
	const hostRefusal = await findWarehouseHostRefusal(connection);
	if (hostRefusal) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: hostRefusal });
	}
	const job = await createQueuedJob({
		id: crypto.randomUUID(),
		userId: input.userId,
		orgId: input.orgId,
		projectName: input.projectName,
		onboardingChatId: input.onboardingChatId,
		provider: connection.provider,
		encryptedCredentials: encryptJobSetup(setup),
	});

	scheduleProvisioningJob(job.id, {
		userId: input.userId,
		orgId: input.orgId,
		projectName: input.projectName,
		...setup,
	});

	return { jobId: job.id, status: 'queued' };
}

/** Restarts the latest stopped setup of an onboarding chat with its stored credentials and business context. */
export async function retryWarehouseProvisioning(
	userId: string,
	onboardingChatId: string,
): Promise<PublicWarehouseProvisioningJob> {
	const previousJob = await warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(
		userId,
		onboardingChatId,
	);
	if (!previousJob || !isStoppedStatus(previousJob.status)) {
		throw new TRPCError({ code: 'CONFLICT', message: 'There is no stopped warehouse setup to retry.' });
	}
	if (!previousJob.encryptedCredentials) {
		throw new TRPCError({
			code: 'PRECONDITION_FAILED',
			message: 'The connection details are no longer stored. Enter them again in the connection form.',
		});
	}
	await assertNoWarehouseSetupInProgress(userId);

	const setup = decryptJobSetup(previousJob);
	const job = await createQueuedJob({
		id: crypto.randomUUID(),
		userId,
		orgId: previousJob.orgId,
		projectName: previousJob.projectName,
		onboardingChatId,
		provider: previousJob.provider,
		encryptedCredentials: previousJob.encryptedCredentials,
		businessContext: previousJob.businessContext,
		modelSelection: previousJob.modelSelection,
		modelProjectId: previousJob.modelProjectId,
	});
	await updateJob(previousJob.id, { encryptedCredentials: null });

	scheduleProvisioningJob(job.id, {
		userId,
		orgId: job.orgId,
		projectName: job.projectName,
		...setup,
	});

	return toPublicWarehouseProvisioningJob(job);
}

/**
 * Cancels the user's setup in progress. A worker still running it stops at its next update and rolls back what it
 * created; a setup no worker holds is rolled back here.
 */
export async function cancelWarehouseProvisioning(userId: string): Promise<boolean> {
	const activeJob = await warehouseProvisioningJobQueries.getActiveWarehouseProvisioningJobByUser(userId);
	if (!activeJob) {
		return false;
	}
	const cancelledJob = await warehouseProvisioningJobQueries.cancelWarehouseProvisioningJob(
		activeJob.id,
		SETUP_CANCELLED_MESSAGE,
	);
	if (!cancelledJob) {
		return false;
	}
	if (!hasLiveLease(cancelledJob)) {
		await cleanUpCancelledJob(cancelledJob.id);
	}
	return true;
}

/**
 * Waits until the setup of an onboarding chat needs the agent: its connection is verified while business
 * context is still missing, it stopped, it is ready, or the wait times out.
 */
export async function waitForWarehouseSetup(
	userId: string,
	onboardingChatId: string,
	abortSignal?: AbortSignal,
): Promise<WarehouseSetupWaitResult> {
	const deadline = Date.now() + SETUP_WAIT_TIMEOUT_MS;
	let job = await warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(userId, onboardingChatId);

	while (!getSetupCheckpoint(job) && Date.now() < deadline && !abortSignal?.aborted) {
		await sleep(SETUP_WAIT_POLL_MS, undefined, { signal: abortSignal }).catch(() => undefined);
		job = await warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(userId, onboardingChatId);
	}

	return {
		outcome: getSetupCheckpoint(job) ?? 'running',
		setup: job ? toWarehouseSetup(job) : null,
	};
}

/** What the onboarding agent knows about the warehouse setup when a turn starts. */
export async function getOnboardingWarehouseState(
	userId: string,
	onboardingChatId: string,
): Promise<OnboardingWarehouseState> {
	const [job, connectionCheck] = await Promise.all([
		warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(userId, onboardingChatId),
		warehouseConnectionCheckQueries.getLatestWarehouseConnectionCheck(userId),
	]);
	const hasUnresolvedFailedTest =
		connectionCheck !== null &&
		connectionCheck.outcome !== 'ok' &&
		(!job || connectionCheck.createdAt > job.createdAt);

	return {
		setup: job ? toWarehouseSetup(job) : null,
		failedConnectionTest: hasUnresolvedFailedTest
			? { provider: connectionCheck.provider, error: connectionCheck.error }
			: null,
	};
}

/** Stores the business context on the chat's latest setup, which finalizes once its metadata is synced. */
export async function submitWarehouseBusinessContext(
	userId: string,
	onboardingChatId: string,
	finalization: WarehouseProvisioningFinalization,
): Promise<{ jobId: string; status: WarehouseProvisioningStatus }> {
	const job = await warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(userId, onboardingChatId);
	if (!job) {
		throw new Error('No warehouse setup was started in this conversation.');
	}
	if (job.status === 'ready' || job.status === 'finalizing' || job.status === 'publishing') {
		return { jobId: job.id, status: job.status };
	}

	await updateJob(job.id, {
		businessContext: { ...(job.businessContext ?? {}), ...finalization.businessContext },
		modelSelection: finalization.modelSelection ?? null,
		modelProjectId: finalization.modelProjectId,
	});
	if (isStoppedStatus(job.status)) {
		throw new Error(
			`${job.error ?? 'The warehouse setup failed.'} The business context was saved and will be used when the setup is retried.`,
		);
	}

	await maybeStartFinalization(job.id);
	const updatedJob = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(job.id);
	return { jobId: job.id, status: updatedJob?.status ?? job.status };
}

export async function getWarehouseProvisioningJob(
	jobId: string,
	userId: string,
): Promise<PublicWarehouseProvisioningJob | null> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJob(jobId, userId);
	return job ? toPublicWarehouseProvisioningJob(job) : null;
}

export async function getActiveWarehouseProvisioningJob(
	userId: string,
	onboardingChatId: string,
): Promise<PublicWarehouseProvisioningJob | null> {
	const job = await warehouseProvisioningJobQueries.getActiveWarehouseProvisioningJob(userId, onboardingChatId);
	return job ? toPublicWarehouseProvisioningJob(job) : null;
}

export async function getLatestWarehouseProvisioningJob(
	userId: string,
	onboardingChatId: string,
): Promise<PublicWarehouseProvisioningJob | null> {
	const job = await warehouseProvisioningJobQueries.getLatestWarehouseProvisioningJob(userId, onboardingChatId);
	return job ? toPublicWarehouseProvisioningJob(job) : null;
}

/** Projects left by a stopped setup are being rolled back, so they do not count as connected. */
export async function hasConnectedProject(userId: string): Promise<boolean> {
	const [projects, stoppedSetupProjectIds] = await Promise.all([
		projectQueries.listUserProjects(userId),
		warehouseProvisioningJobQueries.listStoppedSetupProjectIds(userId),
	]);
	const rolledBackProjectIds = new Set(stoppedSetupProjectIds);
	return projects.some(
		(project) =>
			!rolledBackProjectIds.has(project.id) &&
			project.path !== null &&
			extractConfiguredDatabases(project.path).length > 0,
	);
}

async function assertNoWarehouseSetupInProgress(userId: string): Promise<void> {
	const activeJob = await warehouseProvisioningJobQueries.getActiveWarehouseProvisioningJobByUser(userId);
	if (activeJob) {
		throw new TRPCError({ code: 'CONFLICT', message: SETUP_IN_PROGRESS_MESSAGE });
	}

	if (await hasConnectedProject(userId)) {
		throw new TRPCError({
			code: 'CONFLICT',
			message: 'Your warehouse project is already connected.',
		});
	}
}

async function createQueuedJob(job: Omit<NewWarehouseProvisioningJob, 'status'>): Promise<DBWarehouseProvisioningJob> {
	try {
		return await warehouseProvisioningJobQueries.createWarehouseProvisioningJob({ ...job, status: 'queued' });
	} catch (error) {
		const activeJob = await warehouseProvisioningJobQueries.getActiveWarehouseProvisioningJobByUser(job.userId);
		if (activeJob) {
			throw new TRPCError({ code: 'CONFLICT', message: SETUP_IN_PROGRESS_MESSAGE });
		}
		throw error;
	}
}

function scheduleProvisioningJob(jobId: string, input: ProvisionWarehouseInput): void {
	setImmediate(() => {
		void runProvisioningJob(jobId, input).catch(logReconciliationError);
	});
}

async function runProvisioningJob(
	jobId: string,
	input: ProvisionWarehouseInput,
	statuses: WarehouseProvisioningStatus[] = PROVISIONING_STATUSES,
): Promise<void> {
	const job = await claimJob(jobId, statuses);
	if (!job) {
		return;
	}

	await withJobLease(jobId, async () => {
		const awaitingContextSources = await provisionWarehouse(jobId, input);
		if (awaitingContextSources) {
			await updateJob(jobId, { status: 'awaiting_sources', attempts: 0 });
		}
	});
	await maybeStartFinalization(jobId);
}

/**
 * The business context card is shown while the setup awaits its sources, so the agent hands over to it.
 * Setups started before the card existed wait at awaiting_context without business context, so the agent finishes them.
 */
function getSetupCheckpoint(job: DBWarehouseProvisioningJob | null): WarehouseSetupOutcome | null {
	if (!job) {
		return 'not_started';
	}
	if (job.status === 'ready' || job.status === 'failed' || job.status === 'cancelled') {
		return job.status;
	}
	if (job.status === 'awaiting_sources' || (job.status === 'awaiting_context' && !job.businessContext)) {
		return 'connection_verified';
	}
	return null;
}

function toPublicWarehouseProvisioningJob(job: DBWarehouseProvisioningJob): PublicWarehouseProvisioningJob {
	return {
		id: job.id,
		provider: job.provider,
		status: job.status,
		failedStatus: job.failedStatus,
		projectId: job.projectId,
		projectName: job.projectName,
		logs: job.logs,
		error: job.error,
		warnings: job.warnings,
		cause: getFailureCause(job),
		businessContextProvided: Boolean(job.businessContext),
		canRetry: canRetryJob(job),
	};
}

function toWarehouseSetup(job: DBWarehouseProvisioningJob): WarehouseSetup {
	return {
		provider: job.provider,
		status: job.status,
		failedStatus: job.failedStatus,
		error: job.error,
		cause: getFailureCause(job),
		logs: getCommandLogs(job),
		businessContextProvided: Boolean(job.businessContext),
		canRetry: canRetryJob(job),
	};
}

function getFailureCause(job: DBWarehouseProvisioningJob): string | null {
	if (job.status !== 'failed' || !job.errorDetail || job.errorDetail === job.error || isExplainedByLogs(job)) {
		return null;
	}
	return job.errorDetail.slice(0, FAILURE_CAUSE_LIMIT);
}

/** A failed command is explained by its logs, which its cause would only repeat. */
function isExplainedByLogs(job: DBWarehouseProvisioningJob): boolean {
	return COMMAND_FAILURE_PATTERN.test(job.errorDetail ?? '') && getCommandLogs(job) !== null;
}

/** Logs belong to the last command, so they would mislead about a step that runs no command. */
function getCommandLogs(job: DBWarehouseProvisioningJob): string | null {
	const step = isStoppedStatus(job.status) ? job.failedStatus : job.status;
	if (!job.logs || !step || !COMMAND_STATUSES.includes(step)) {
		return null;
	}
	return job.logs.slice(-AGENT_LOGS_LIMIT);
}

function canRetryJob(job: DBWarehouseProvisioningJob): boolean {
	return isStoppedStatus(job.status) && job.encryptedCredentials !== null;
}

function isStoppedStatus(status: WarehouseProvisioningStatus): boolean {
	return status === 'failed' || status === 'cancelled';
}

function hasLiveLease(job: DBWarehouseProvisioningJob): boolean {
	return job.lockedAt !== null && job.lockedAt.getTime() > Date.now() - JOB_LEASE_MS;
}

function encryptJobSetup({ credentials, contextSources, tableSelection }: PersistedWarehouseSetup): string {
	return encryptSecret(JSON.stringify({ version: 3, contextSources, credentials, tableSelection }));
}

function decryptJobSetup(job: DBWarehouseProvisioningJob): PersistedWarehouseSetup {
	if (!job.encryptedCredentials) {
		throw new Error('Warehouse credentials are unavailable');
	}
	const persistedCredentials = persistedCredentialsSchema.parse(JSON.parse(decryptSecret(job.encryptedCredentials)));
	return {
		...warehouseCredentialsSchema.parse({
			provider: job.provider,
			credentials: persistedCredentials.credentials,
		}),
		tableSelection:
			persistedCredentials.version === 1 ? { mode: 'all' as const } : persistedCredentials.tableSelection,
		contextSources: persistedCredentials.version === 3 ? persistedCredentials.contextSources : {},
	};
}

export async function submitWarehouseContextSources(
	jobId: string,
	userId: string,
	contextSources: OnboardingContextSources,
	businessContext: WarehouseProvisioningBusinessContext,
): Promise<void> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJob(jobId, userId);
	if (!job) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Warehouse setup job not found' });
	}
	if (job.status === 'failed' || job.status === 'cancelled') {
		throw new TRPCError({ code: 'BAD_REQUEST', message: job.error ?? 'Warehouse setup failed' });
	}
	if (job.status !== 'awaiting_sources') {
		if (['syncing', 'registering', 'awaiting_context', 'finalizing', 'publishing', 'ready'].includes(job.status)) {
			return;
		}
		throw new TRPCError({ code: 'CONFLICT', message: 'The warehouse connection is still being verified.' });
	}
	if (!job.encryptedCredentials || !job.temporaryDirectory) {
		throw new TRPCError({ code: 'INTERNAL_SERVER_ERROR', message: 'Warehouse setup cannot be resumed.' });
	}

	const projectDir = job.temporaryDirectory;
	const storedSetup = decryptJobSetup(job);
	const setup: PersistedWarehouseSetup = {
		...storedSetup,
		contextSources: { ...storedSetup.contextSources, ...onboardingContextSourcesSchema.parse(contextSources) },
	};
	const input: ProvisionWarehouseInput = {
		userId: job.userId,
		orgId: job.orgId,
		projectName: job.projectName,
		...setup,
	};
	const claimedJob = await claimJob(jobId, ['awaiting_sources']);
	if (!claimedJob) {
		const currentJob = await warehouseProvisioningJobQueries.getWarehouseProvisioningJob(jobId, userId);
		if (currentJob?.status === 'awaiting_sources') {
			throw new TRPCError({
				code: 'CONFLICT',
				message: 'Business context files are still being updated. Try again.',
			});
		}
		return;
	}

	try {
		await updateJob(jobId, {
			status: 'syncing',
			logs: '',
			warnings: [],
			businessContext: { ...(job.businessContext ?? {}), ...businessContext },
			encryptedCredentials: encryptJobSetup(setup),
		});
	} catch (error) {
		await warehouseProvisioningJobQueries.releaseWarehouseProvisioningJobLock(jobId, WORKER_ID);
		throw error;
	}

	setImmediate(() => {
		void (async () => {
			await withJobLease(jobId, () => syncWarehouse(jobId, input, projectDir));
			const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
			if (job?.status === 'cancelled') {
				await cleanUpCancelledJob(jobId);
				return;
			}
			await maybeStartFinalization(jobId);
		})().catch(logReconciliationError);
	});
}

async function provisionWarehouse(
	jobId: string,
	input: ProvisionWarehouseInput,
	pauseForContextSources = true,
): Promise<boolean> {
	let projectDir: string | null = null;
	let preserveTemporaryDirectory = false;

	try {
		projectDir = createTempProjectDir('warehouse-onboarding');
		await updateJob(jobId, { temporaryDirectory: projectDir });
		const existingProject = await projectQueries.getProjectByOrgAndName(input.orgId, input.projectName);
		if (existingProject) {
			throw new ProjectNameConflictError(input.projectName);
		}

		const projectConfig = await prepareProjectConfig(input);

		await updateJob(jobId, { status: 'initializing', logs: '' });
		writeWarehouseConfig(
			projectDir,
			input.projectName,
			input.provider,
			projectConfig.databaseConfig,
			input.tableSelection,
			projectConfig.contextSources,
		);
		const commandEnvironment = createCommandEnvironment(projectConfig.envVars);
		const commandLogs: CommandLogs = {
			redactor: createWarehouseLogRedactor(projectConfig.envVars),
			publish: (logs) => updateJob(jobId, { logs }),
			assertNotCancelled: () => assertJobNotCancelled(jobId),
		};
		await runNaoCommand(['init', '--yes'], projectDir, commandEnvironment, INIT_TIMEOUT_MS, commandLogs);

		writeWarehouseConfig(
			projectDir,
			input.projectName,
			input.provider,
			projectConfig.databaseConfig,
			input.tableSelection,
			projectConfig.contextSources,
		);

		await updateJob(jobId, { status: 'debugging', logs: '' });
		await runNaoCommand(['debug'], projectDir, commandEnvironment, DEBUG_TIMEOUT_MS, commandLogs);

		if (pauseForContextSources) {
			preserveTemporaryDirectory = true;
			return true;
		} else {
			await updateJob(jobId, { status: 'syncing', logs: '' });
			preserveTemporaryDirectory = true;
			await syncWarehouse(jobId, input, projectDir);
		}
	} catch (error) {
		if (projectDir) {
			await cleanupStagedWarehouseContextFiles(jobId, projectDir);
		}
		if (error instanceof WarehouseSetupCancelledError) {
			return false;
		}
		logger.error(`Warehouse provisioning failed: ${describeError(error)}`, {
			source: 'system',
			context: {
				jobId,
				error: serializeError(error),
			},
		});
		await failJob(jobId, getPublicProvisioningError(error), describeError(error));
	} finally {
		if (projectDir && !preserveTemporaryDirectory) {
			fs.rmSync(projectDir, { recursive: true, force: true });
		}
	}
	return false;
}

async function syncWarehouse(jobId: string, input: ProvisionWarehouseInput, projectDir: string): Promise<void> {
	let registeredProjectId: string | null = null;
	let registeredProjectPath: string | null = null;

	try {
		const projectConfig = await prepareProjectConfig(input);
		await restoreWarehouseContextFiles(jobId, projectDir);
		writeWarehouseConfig(
			projectDir,
			input.projectName,
			input.provider,
			projectConfig.databaseConfig,
			input.tableSelection,
			projectConfig.contextSources,
		);
		const commandEnvironment = createCommandEnvironment(projectConfig.envVars);
		const publishLogs = createSyncLogPublisher(jobId, createWarehouseLogRedactor(projectConfig.envVars));
		await updateJob(jobId, { warnings: projectConfig.warnings });
		await runNaoCommand(
			['sync', '--provider', 'databases'],
			projectDir,
			commandEnvironment,
			null,
			publishLogs('Database'),
		);
		if (!hasSyncedWarehouseTables(projectDir)) {
			throw new WarehousePreparationError(
				'None of the selected tables were synced. They may have been renamed, removed, or become inaccessible.',
			);
		}
		const warnings = await syncOptionalContextSources(
			jobId,
			projectConfig.contextSources,
			projectDir,
			commandEnvironment,
			projectConfig.warnings,
			publishLogs,
		);

		const projectId = crypto.randomUUID();
		registeredProjectId = projectId;
		registeredProjectPath = path.resolve(env.NAO_PROJECTS_DIR, projectId);
		await updateJob(jobId, { status: 'registering' });
		const project = await createNewProject({
			sourceDir: projectDir,
			projectName: input.projectName,
			orgId: input.orgId,
			userId: input.userId,
			projectId,
		});
		registeredProjectId = project.projectId;
		registeredProjectPath = path.resolve(env.NAO_PROJECTS_DIR, project.projectId);
		await updateJob(jobId, { projectId: project.projectId });

		const registeredProject = await projectQueries.getProjectById(project.projectId);
		if (!registeredProject?.path) {
			throw new Error('Created project path is missing');
		}
		registeredProjectPath = registeredProject.path;

		await saveProjectWarehouseEnvVars(project.projectId, input.provider, projectConfig.envVars, {
			...(projectConfig.contextSources.github && {
				githubConnection: {
					repoFullName: projectConfig.contextSources.github.repoFullName,
					accessToken: projectConfig.contextSources.github.accessToken,
				},
			}),
		});

		await updateJob(jobId, {
			status: 'awaiting_context',
			projectId: project.projectId,
			warnings,
			attempts: 0,
			temporaryDirectory: null,
		});
		await cleanupStagedWarehouseContextFiles(jobId, projectDir);
		await assertJobNotCancelled(jobId);
	} catch (error) {
		if (registeredProjectId && registeredProjectPath) {
			await rollbackRegisteredProject(registeredProjectId, registeredProjectPath);
		}
		await cleanupStagedWarehouseContextFiles(jobId, projectDir);
		if (error instanceof WarehouseSetupCancelledError) {
			return;
		}
		logger.error(`Warehouse provisioning failed: ${describeError(error)}`, {
			source: 'system',
			context: {
				jobId,
				error: serializeError(error),
			},
		});
		await failJob(jobId, getPublicProvisioningError(error), describeError(error));
	} finally {
		fs.rmSync(projectDir, { recursive: true, force: true });
	}
}

function hasSyncedWarehouseTables(projectDir: string): boolean {
	const databasesDir = path.join(projectDir, 'databases');
	if (!fs.existsSync(databasesDir)) {
		return false;
	}

	const directories = [databasesDir];
	while (directories.length > 0) {
		const directory = directories.pop();
		if (!directory) {
			continue;
		}
		for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
			if (!entry.isDirectory()) {
				continue;
			}
			if (entry.name.startsWith('table=')) {
				return true;
			}
			directories.push(path.join(directory, entry.name));
		}
	}
	return false;
}

async function prepareProjectConfig(input: ProvisionWarehouseInput): Promise<{
	databaseConfig: Record<string, unknown>;
	envVars: Record<string, string>;
	contextSources: OnboardingContextSources;
	warnings: WarehouseProvisioningWarning[];
}> {
	const provisionConfig = await prepareWarehouseConfig(input.provider, input.credentials);
	const contextSources = input.contextSources;
	const contextEnvVars: Record<string, string> = {
		...(contextSources.notion && {
			[NOTION_API_KEY_ENV]: JSON.stringify(contextSources.notion.apiKey),
		}),
		...(contextSources.confluence && {
			[CONFLUENCE_API_TOKEN_ENV]: JSON.stringify(contextSources.confluence.apiToken),
		}),
		...(contextSources.github && {
			[ONBOARDING_GITHUB_REPOSITORY_URL_ENV]: JSON.stringify(
				authenticatedRepoUrl(contextSources.github.accessToken, contextSources.github.repoFullName),
			),
		}),
	};
	return {
		databaseConfig: provisionConfig.database_config,
		envVars: { ...provisionConfig.env_vars, ...contextEnvVars },
		contextSources,
		warnings: [],
	};
}

type ContextSourceName = WarehouseProvisioningWarning['source'];
type SyncLogPublisher = (label: string) => CommandLogs;

async function syncOptionalContextSources(
	jobId: string,
	contextSources: OnboardingContextSources,
	projectDir: string,
	commandEnvironment: NodeJS.ProcessEnv,
	initialWarnings: WarehouseProvisioningWarning[],
	publishLogs: SyncLogPublisher,
): Promise<WarehouseProvisioningWarning[]> {
	const sources: Array<{
		source: ContextSourceName;
		label: string;
		provider: string;
		enabled: boolean;
	}> = [
		{ source: 'notion', label: 'Notion', provider: 'notion', enabled: Boolean(contextSources.notion) },
		{
			source: 'confluence',
			label: 'Confluence',
			provider: 'confluence',
			enabled: Boolean(contextSources.confluence),
		},
		{ source: 'github', label: 'GitHub', provider: 'repositories', enabled: Boolean(contextSources.github) },
	];
	const warnings = [...initialWarnings];

	for (const source of sources.filter(({ enabled }) => enabled)) {
		try {
			await runNaoCommand(
				['sync', '--provider', source.provider],
				projectDir,
				commandEnvironment,
				null,
				publishLogs(source.label),
			);
		} catch (error) {
			if (error instanceof WarehouseSetupCancelledError) {
				throw error;
			}
			logger.warn(`${source.label} context sync failed: ${String(error)}`, {
				source: 'system',
				context: { jobId, contextSource: source.source },
			});
			warnings.push(
				createContextSourceWarning(
					source.source,
					`${source.label} could not be synced. Warehouse setup continued without it.`,
				),
			);
			await updateJob(jobId, { warnings });
		}
	}

	return warnings;
}

function createSyncLogPublisher(jobId: string, redactor: WarehouseLogRedactor): SyncLogPublisher {
	const outputBySource = new Map<string, string>();
	return (label) => ({
		redactor,
		assertNotCancelled: () => assertJobNotCancelled(jobId),
		publish: async (output) => {
			outputBySource.set(label, output);
			const logs = [...outputBySource].map(([source, value]) => `## ${source}\n${value}`).join('\n\n');
			await updateJob(jobId, { logs: logs.slice(-COMMAND_OUTPUT_LIMIT) });
		},
	});
}

function createContextSourceWarning(source: ContextSourceName, message: string): WarehouseProvisioningWarning {
	return { source, message };
}

async function cleanupStagedWarehouseContextFiles(jobId: string, projectDir: string): Promise<void> {
	try {
		await cleanupWarehouseContextFiles(jobId, projectDir);
	} catch (error) {
		logger.warn(`Could not clean up staged warehouse context files: ${String(error)}`, {
			source: 'system',
			context: { jobId },
		});
	}
}

async function maybeStartFinalization(jobId: string): Promise<void> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
	if (!job || job.status !== 'awaiting_context' || !job.projectId || !job.businessContext || !job.modelProjectId) {
		return;
	}
	if (job.attempts >= MAX_JOB_ATTEMPTS) {
		await failExhaustedJob(job);
		return;
	}

	const claimedJob = await claimJob(jobId, ['awaiting_context']);
	if (!claimedJob) {
		return;
	}

	try {
		await updateJob(jobId, { status: 'finalizing' });
	} catch (error) {
		await warehouseProvisioningJobQueries.releaseWarehouseProvisioningJobLock(jobId, WORKER_ID);
		throw error;
	}

	setImmediate(() => {
		void withJobLease(jobId, () => finalizeWarehouseProvisioning(jobId)).catch(logReconciliationError);
	});
}

async function finalizeWarehouseProvisioning(jobId: string): Promise<void> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
	if (!job || job.status !== 'finalizing' || !job.projectId || !job.businessContext || !job.modelProjectId) {
		return;
	}

	let registeredProjectPath = path.resolve(env.NAO_PROJECTS_DIR, job.projectId);
	let managedRepository: Awaited<ReturnType<typeof provisionManagedGithubRepository>> = null;

	try {
		const registeredProject = await projectQueries.getProjectById(job.projectId);
		if (!registeredProject?.path) {
			throw new Error('Created project path is missing');
		}
		registeredProjectPath = registeredProject.path;

		if (!job.modelSelection) {
			throw new Error('The onboarding model is unavailable');
		}

		await generateOnboardingRules(
			job.projectId,
			job.businessContext,
			job.modelSelection,
			job.modelProjectId,
			job.userId,
		);

		if (!env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING) {
			await updateJob(jobId, { status: 'publishing' });
			managedRepository = await publishProject({
				projectId: job.projectId,
				projectName: job.projectName,
				projectDir: registeredProjectPath,
			});
		}
		await updateJob(jobId, {
			status: 'ready',
			encryptedCredentials: null,
			temporaryDirectory: null,
			finishedAt: new Date(),
		});
		await reconcileProjectReadiness(job.projectId);
	} catch (error) {
		await rollbackRegisteredProject(job.projectId, registeredProjectPath, managedRepository?.repoFullName);
		if (error instanceof WarehouseSetupCancelledError) {
			return;
		}
		logger.error(`Warehouse finalization failed: ${describeError(error)}`, {
			source: 'system',
			context: {
				jobId,
				projectId: job.projectId,
				projectName: job.projectName,
				error: serializeError(error),
			},
		});
		await failJob(jobId, getPublicFinalizationError(error), describeError(error));
	}
}

async function publishProject(
	input: Parameters<typeof provisionManagedGithubRepository>[0],
): Promise<Awaited<ReturnType<typeof provisionManagedGithubRepository>>> {
	try {
		return await provisionManagedGithubRepository(input);
	} catch (error) {
		throw new ProjectPublishingError(error);
	}
}

async function rollbackRegisteredProject(
	projectId: string,
	projectPath: string,
	managedRepositoryFullName?: string,
): Promise<void> {
	const cleanupErrors: unknown[] = [];

	if (managedRepositoryFullName) {
		try {
			await deleteManagedGithubRepository(managedRepositoryFullName);
		} catch (error) {
			cleanupErrors.push(error);
		}
	}
	try {
		await scheduledJobQueries.deleteJobByUniqueKey(contextRecommendationsJobUniqueKey(projectId));
	} catch (error) {
		cleanupErrors.push(error);
	}
	try {
		await projectQueries.deleteProject(projectId);
	} catch (error) {
		cleanupErrors.push(error);
	}
	try {
		fs.rmSync(projectPath, { recursive: true, force: true });
	} catch (error) {
		cleanupErrors.push(error);
	}

	if (cleanupErrors.length > 0) {
		logger.error('Failed to fully roll back warehouse project', {
			source: 'system',
			context: {
				projectId,
				errors: cleanupErrors.map(serializeError),
			},
		});
	}
}

function writeWarehouseConfig(
	projectDir: string,
	projectName: string,
	provider: WarehouseProvider,
	databaseConfig: Record<string, unknown>,
	tableSelection: WarehouseTableSelection,
	contextSources: OnboardingContextSources,
): void {
	const include =
		tableSelection.mode === 'selected'
			? [
					...new Set([
						...(tableSelection.schemas ?? []).map((schema) => `${escapeGlob(schema)}.*`),
						...tableSelection.tables.map(
							({ schema, table }) => `${escapeGlob(schema)}.${escapeGlob(table)}`,
						),
					]),
				]
			: undefined;
	const config = yaml.dump({
		project_name: projectName,
		databases: [
			{ ...databaseConfig, name: provider, templates: ['columns', 'preview'], ...(include && { include }) },
		],
		...(contextSources.notion && {
			notion: {
				api_key: `\${{ env('${NOTION_API_KEY_ENV}') }}`,
				pages: contextSources.notion.pages,
			},
		}),
		...(contextSources.confluence && {
			confluence: {
				base_url: contextSources.confluence.baseUrl,
				deployment: 'cloud',
				email: contextSources.confluence.email,
				api_token: `\${{ env('${CONFLUENCE_API_TOKEN_ENV}') }}`,
				pages: contextSources.confluence.pages,
			},
		}),
		...(contextSources.github && {
			repos: [
				{
					name: contextSources.github.repoFullName.replace('/', '-'),
					url: `\${{ env('${ONBOARDING_GITHUB_REPOSITORY_URL_ENV}') }}`,
					branch: contextSources.github.branch,
				},
			],
		}),
	});

	fs.writeFileSync(path.join(projectDir, 'nao_config.yaml'), config, { mode: 0o600 });
}

function escapeGlob(value: string): string {
	return value.replaceAll('[', '[[]').replaceAll('*', '[*]').replaceAll('?', '[?]');
}

function createCommandEnvironment(warehouseEnvVars: Record<string, string>): NodeJS.ProcessEnv {
	return {
		PATH: process.env.PATH,
		HOME: process.env.HOME,
		NAO_MODE: process.env.NAO_MODE,
		TMPDIR: process.env.TMPDIR,
		VIRTUAL_ENV: process.env.VIRTUAL_ENV,
		LANG: process.env.LANG,
		LC_ALL: process.env.LC_ALL,
		SSL_CERT_FILE: process.env.SSL_CERT_FILE,
		REQUESTS_CA_BUNDLE: process.env.REQUESTS_CA_BUNDLE,
		HTTPS_PROXY: process.env.HTTPS_PROXY,
		HTTP_PROXY: process.env.HTTP_PROXY,
		NO_PROXY: process.env.NO_PROXY,
		...warehouseEnvVars,
	};
}

function runNaoCommand(
	args: string[],
	cwd: string,
	env: NodeJS.ProcessEnv,
	timeoutMs: number | null,
	logs: CommandLogs,
): Promise<void> {
	return new Promise((resolve, reject) => {
		const child = spawn('nao', args, {
			cwd,
			env,
			stdio: ['ignore', 'pipe', 'pipe'],
		});
		let settled = false;
		let output = '';
		let logUpdate: ReturnType<typeof setTimeout> | undefined;
		let pendingLogUpdate = Promise.resolve<unknown>(undefined);
		const publishOutput = (visibleOutput: string) => {
			pendingLogUpdate = pendingLogUpdate
				.then(() => logs.publish(visibleOutput))
				.catch((error) => {
					if (error instanceof WarehouseSetupCancelledError) {
						stopCommand(error);
						return;
					}
					logger.warn(`Could not publish warehouse command logs: ${String(error)}`, { source: 'system' });
				});
		};
		const stopCommand = (error: Error) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimers();
			child.kill('SIGTERM');
			reject(error);
		};
		const clearTimers = () => {
			clearTimeout(timeout);
			void stopCancellationChecks();
		};
		const flushOutput = async () => {
			if (logUpdate) {
				clearTimeout(logUpdate);
				logUpdate = undefined;
			}
			publishOutput(toVisibleOutput(output));
			await pendingLogUpdate;
		};
		const captureOutput = (chunk: Buffer) => {
			output = logs.redactor.redact(`${output}${chunk.toString('utf8')}`).slice(-COMMAND_OUTPUT_LIMIT);
			if (!logUpdate) {
				logUpdate = setTimeout(() => {
					logUpdate = undefined;
					publishOutput(logs.redactor.withholdPartialSecret(toVisibleOutput(output)));
				}, COMMAND_LOG_UPDATE_MS);
			}
		};
		child.stdout.on('data', captureOutput);
		child.stderr.on('data', captureOutput);
		const timeout =
			timeoutMs === null
				? undefined
				: setTimeout(() => {
						if (settled) {
							return;
						}
						settled = true;
						clearTimers();
						child.kill('SIGTERM');
						void flushOutput().finally(() => reject(new Error(`nao ${args[0]} timed out`)));
					}, timeoutMs);
		const stopCancellationChecks = repeatInBackground(
			'Warehouse setup cancellation check',
			fromPromise(() =>
				logs.assertNotCancelled().catch((error) => {
					if (error instanceof WarehouseSetupCancelledError) {
						stopCommand(error);
						return;
					}
					logger.warn(`Could not check whether warehouse setup was cancelled: ${String(error)}`, {
						source: 'system',
					});
				}),
			),
			COMMAND_CANCELLATION_CHECK_MS,
		);

		child.once('error', async (error) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimers();
			await flushOutput();
			reject(new Error(`Could not start nao ${args[0]}: ${error.message}`));
		});
		child.once('close', async (code) => {
			if (settled) {
				return;
			}
			settled = true;
			clearTimers();
			await flushOutput();
			if (code === 0) {
				resolve();
			} else {
				const details = output.trim();
				reject(new Error(`nao ${args[0]} failed${details ? `: ${details}` : ''}`));
			}
		});
	});
}

function toVisibleOutput(output: string): string {
	return output.replace(ANSI_ESCAPE_PATTERN, '').replaceAll('\r', '\n');
}

let reconcilerStarted = false;

export function startWarehouseProvisioningReconciler(): void {
	if (reconcilerStarted) {
		return;
	}
	reconcilerStarted = true;

	repeatInBackground(
		'Warehouse provisioning reconciliation',
		fromPromise(() => reconcileWarehouseProvisioningJobs()),
		JOB_RECONCILIATION_MS,
		{ immediately: true },
	);
}

export async function reconcileWarehouseProvisioningJobs(): Promise<void> {
	await warehouseProvisioningJobQueries.clearFinishedWarehouseProvisioningCredentials(
		new Date(Date.now() - FAILED_CREDENTIALS_RETENTION_MS),
	);
	const staleBefore = new Date(Date.now() - JOB_LEASE_MS);
	const [jobs, abandonedCancelledJobs] = await Promise.all([
		warehouseProvisioningJobQueries.listRecoverableWarehouseProvisioningJobs(RECOVERABLE_STATUSES, staleBefore),
		warehouseProvisioningJobQueries.listAbandonedCancelledWarehouseProvisioningJobs(staleBefore),
	]);

	await Promise.all(abandonedCancelledJobs.map((job) => cleanUpCancelledJob(job.id)));
	await Promise.all(
		jobs.map(async (job) => {
			if (job.status === 'awaiting_sources') {
				if (!job.temporaryDirectory || !fs.existsSync(job.temporaryDirectory)) {
					await recoverProvisioningJob(job.id, ['awaiting_sources']);
				} else {
					await warehouseProvisioningJobQueries.releaseStaleWarehouseProvisioningJobContextFileLock(
						job.id,
						staleBefore,
					);
				}
				return;
			}
			if (job.status !== 'awaiting_context' && job.attempts >= MAX_JOB_ATTEMPTS) {
				await failExhaustedJob(job);
				return;
			}
			if (PROVISIONING_STATUSES.includes(job.status)) {
				await recoverProvisioningJob(job.id);
				return;
			}
			if (job.status === 'awaiting_context') {
				await maybeStartFinalization(job.id);
				return;
			}
			await recoverFinalizationJob(job.id);
		}),
	);
}

async function recoverProvisioningJob(
	jobId: string,
	statuses: WarehouseProvisioningStatus[] = PROVISIONING_STATUSES,
): Promise<void> {
	const job = await claimJob(jobId, statuses);
	if (!job) {
		return;
	}
	const resumeSync = job.status === 'syncing' || job.status === 'registering';

	await withJobLease(jobId, async () => {
		try {
			if (job.temporaryDirectory) {
				fs.rmSync(job.temporaryDirectory, { recursive: true, force: true });
			}

			if (job.projectId) {
				const registeredProject = await projectQueries.getProjectById(job.projectId);
				await rollbackRegisteredProject(
					job.projectId,
					registeredProject?.path ?? path.resolve(env.NAO_PROJECTS_DIR, job.projectId),
				);
			}

			const setup = decryptJobSetup(job);

			await updateJob(jobId, {
				status: 'queued',
				projectId: null,
				error: null,
				temporaryDirectory: null,
				finishedAt: null,
			});
			const awaitingContextSources = await provisionWarehouse(
				jobId,
				{
					userId: job.userId,
					orgId: job.orgId,
					projectName: job.projectName,
					...setup,
				},
				!resumeSync,
			);
			if (awaitingContextSources) {
				await updateJob(jobId, { status: 'awaiting_sources', attempts: 0 });
			}
		} catch (error) {
			if (error instanceof WarehouseSetupCancelledError) {
				return;
			}
			logger.error(`Warehouse provisioning recovery failed: ${describeError(error)}`, {
				source: 'system',
				context: { jobId, error: serializeError(error) },
			});
			await failJob(jobId, getPublicProvisioningError(error), describeError(error));
		}
	});

	await maybeStartFinalization(jobId);
}

async function recoverFinalizationJob(jobId: string): Promise<void> {
	const job = await claimJob(jobId, FINALIZATION_STATUSES);
	if (!job) {
		return;
	}

	await withJobLease(jobId, async () => {
		await updateJob(jobId, { status: 'finalizing' });
		await finalizeWarehouseProvisioning(jobId);
	});
}

async function failExhaustedJob(job: DBWarehouseProvisioningJob): Promise<void> {
	await cleanUpStoppedJob(job, job.status);
	await failJob(
		job.id,
		'Warehouse setup stopped unexpectedly several times. Please try again.',
		`Abandoned ${job.attempts} times while ${job.status}: each worker stopped before finishing, for example on a server restart.`,
		{ lockedBy: null, lockedAt: null },
	);
}

/**
 * A worker releases its lock once it has rolled back a cancelled setup, so a cancelled job still holding a lock
 * was left by a worker that stopped before cleaning up.
 */
async function cleanUpCancelledJob(jobId: string): Promise<void> {
	const job = await claimJob(jobId, ['cancelled']);
	if (!job) {
		return;
	}

	await cleanUpStoppedJob(job, job.failedStatus ?? job.status);
	await warehouseProvisioningJobQueries.clearWarehouseProvisioningJobLock(jobId);
}

async function cleanUpStoppedJob(
	job: DBWarehouseProvisioningJob,
	stoppedAtStatus: WarehouseProvisioningStatus,
): Promise<void> {
	if (job.temporaryDirectory) {
		await cleanupStagedWarehouseContextFiles(job.id, job.temporaryDirectory);
		try {
			fs.rmSync(job.temporaryDirectory, { recursive: true, force: true });
		} catch (error) {
			logger.error('Failed to clean up stopped warehouse setup', {
				source: 'system',
				context: { jobId: job.id, error: serializeError(error) },
			});
		}
	}
	if (job.projectId) {
		const managedRepositoryFullName =
			stoppedAtStatus === 'publishing'
				? getManagedGithubRepositoryFullName({ projectId: job.projectId, projectName: job.projectName })
				: null;
		await rollbackRegisteredProject(
			job.projectId,
			path.resolve(env.NAO_PROJECTS_DIR, job.projectId),
			managedRepositoryFullName ?? undefined,
		);
	}
}

async function claimJob(
	jobId: string,
	statuses: WarehouseProvisioningStatus[],
): Promise<DBWarehouseProvisioningJob | null> {
	return warehouseProvisioningJobQueries.claimWarehouseProvisioningJob(
		jobId,
		WORKER_ID,
		statuses,
		new Date(Date.now() - JOB_LEASE_MS),
	);
}

async function withJobLease(jobId: string, operation: () => Promise<void>): Promise<void> {
	try {
		await runEffect(
			fromPromise(() => operation()).pipe(
				withHeartbeat({
					name: 'Warehouse provisioning job lease renewal',
					beat: () => warehouseProvisioningJobQueries.renewWarehouseProvisioningJobLock(jobId, WORKER_ID),
					every: JOB_HEARTBEAT_MS,
				}),
				Effect.withSpan('warehouse-provisioning.job', { attributes: { 'job.id': jobId } }),
			),
		);
	} finally {
		await warehouseProvisioningJobQueries.releaseWarehouseProvisioningJobLock(jobId, WORKER_ID);
	}
}

function logReconciliationError(error: unknown): void {
	logger.error('Warehouse provisioning reconciliation failed', {
		source: 'system',
		context: { error: serializeError(error) },
	});
}

async function updateJob(
	jobId: string,
	update: warehouseProvisioningJobQueries.WarehouseProvisioningJobChanges,
): Promise<void> {
	const persistedJob = await warehouseProvisioningJobQueries.updateWarehouseProvisioningJob(jobId, update);
	if (persistedJob) {
		return;
	}
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
	throw job?.status === 'cancelled' ? new WarehouseSetupCancelledError() : new Error('Warehouse setup job not found');
}

async function assertJobNotCancelled(jobId: string): Promise<void> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
	if (job?.status === 'cancelled') {
		throw new WarehouseSetupCancelledError();
	}
}

/**
 * Keeps the status the job failed at, so the onboarding funnel knows which step broke, and its encrypted
 * credentials, so the setup can be retried until they are cleared after `FAILED_CREDENTIALS_RETENTION_MS`.
 */
async function failJob(
	jobId: string,
	error: string,
	errorDetail: string,
	changes: warehouseProvisioningJobQueries.WarehouseProvisioningJobChanges = {},
): Promise<void> {
	const job = await warehouseProvisioningJobQueries.getWarehouseProvisioningJobById(jobId);
	await updateJob(jobId, {
		...changes,
		status: 'failed',
		failedStatus: job?.status ?? null,
		error,
		errorDetail: errorDetail.slice(0, ERROR_DETAIL_LIMIT),
		temporaryDirectory: null,
		finishedAt: new Date(),
	});
}

class ProjectNameConflictError extends Error {
	constructor(projectName: string) {
		super(`A project named "${projectName}" already exists.`);
	}
}

class ProjectPublishingError extends Error {
	constructor(cause: unknown) {
		super('Project publishing failed', { cause });
	}
}

function getPublicFinalizationError(error: unknown): string {
	if (!(error instanceof ProjectPublishingError)) {
		return FINALIZATION_FAILED_MESSAGE;
	}
	return error.cause instanceof ManagedGithubConfigurationError
		? PUBLISHING_MISCONFIGURED_MESSAGE
		: PUBLISHING_FAILED_MESSAGE;
}

export function getPublicProvisioningError(error: unknown): string {
	if (error instanceof ProjectNameConflictError) {
		return error.message;
	}

	if (error instanceof WarehousePreparationError) {
		return error.message;
	}

	const message = error instanceof Error ? error.message : String(error);
	const commandFailure = message.match(COMMAND_FAILURE_PATTERN);
	if (commandFailure) {
		return `nao ${commandFailure[1].toLowerCase()} ${commandFailure[2].toLowerCase()}. Check the logs for details.`;
	}

	const connector = message.match(/nao-core\[([^\]]+)\]/i)?.[1];

	if (connector && /missing package|no module named|module not found/i.test(message)) {
		return `The ${connector} connector is not installed on this nao instance. Ask an administrator to install nao-core[${connector}] and restart the service.`;
	}

	if (
		/password authentication failed|authentication failed|access denied for user|login failed for user|invalid credentials|unauthorized/i.test(
			message,
		)
	) {
		return 'The warehouse rejected these credentials. Check them and try again.';
	}

	return 'Warehouse setup failed. Check the connection details and try again.';
}
