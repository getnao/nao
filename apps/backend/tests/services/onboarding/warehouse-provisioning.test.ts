import { EventEmitter } from 'node:events';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import yaml from 'js-yaml';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type MockWarehouseJob = {
	id: string;
	userId: string;
	orgId: string;
	projectName: string;
	provider: string;
	status: string;
	failedStatus?: string | null;
	onboardingChatId: string | null;
	projectId: string | null;
	encryptedCredentials: string | null;
	businessContext: Record<string, string> | null;
	modelSelection: Record<string, string> | null;
	modelProjectId: string | null;
	logs: string | null;
	error: string | null;
	warnings: Array<{ source: 'notion' | 'confluence' | 'github'; message: string }> | null;
	errorDetail?: string | null;
	temporaryDirectory: string | null;
	lockedBy: string | null;
	lockedAt: Date | null;
	attempts: number;
	createdAt: Date;
	updatedAt: Date;
	finishedAt: Date | null;
};

const warehouseJobs = vi.hoisted(() => new Map<string, MockWarehouseJob>());
const controls = vi.hoisted(() => ({ failReadyUpdate: false, isCloud: false, lookup: vi.fn() }));
const contextFileControls = vi.hoisted(() => ({ blockCleanup: null as Promise<void> | null }));

vi.mock('dns/promises', () => ({ default: { lookup: controls.lookup } }));

vi.mock('../../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../../src/env')>()),
	get isCloud() {
		return controls.isCloud;
	},
}));

vi.mock('../../../src/handlers/context-recommendations.handler', () => ({
	contextRecommendationsJobUniqueKey: (projectId: string) => `context.recommendations:${projectId}`,
}));
vi.mock('../../../src/services/onboarding/warehouse-context-files', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../../src/services/onboarding/warehouse-context-files')>();
	return {
		...actual,
		cleanupWarehouseContextFiles: async (jobId: string, projectDirectory: string) => {
			if (contextFileControls.blockCleanup) {
				await contextFileControls.blockCleanup;
			}
			return actual.cleanupWarehouseContextFiles(jobId, projectDirectory);
		},
	};
});
vi.mock('../../../src/queries/project.queries', () => ({
	deleteProject: vi.fn(),
	getProjectById: vi.fn(),
	getProjectByOrgAndName: vi.fn(),
	listUserProjects: vi.fn(async () => []),
}));
vi.mock('../../../src/queries/scheduled-job.queries', () => ({
	deleteJobByUniqueKey: vi.fn(),
}));
vi.mock('../../../src/queries/onboarding/warehouse-connection-check.queries', () => ({
	createWarehouseConnectionCheck: vi.fn(),
	getLatestWarehouseConnectionCheck: vi.fn(async () => null),
}));
vi.mock('../../../src/queries/onboarding/warehouse-provisioning-job.queries', () => ({
	createWarehouseProvisioningJob: vi.fn(async (input: Partial<MockWarehouseJob> & { id: string }) => {
		const activeJob = [...warehouseJobs.values()].find(
			(job) => job.userId === input.userId && !['ready', 'failed', 'cancelled'].includes(job.status),
		);
		if (activeJob) {
			throw new Error('Unique active warehouse job');
		}

		const now = new Date();
		const job: MockWarehouseJob = {
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			status: 'queued',
			failedStatus: null,
			onboardingChatId: null,
			projectId: null,
			encryptedCredentials: null,
			businessContext: null,
			modelSelection: null,
			modelProjectId: null,
			logs: null,
			error: null,
			warnings: null,
			temporaryDirectory: null,
			lockedBy: null,
			lockedAt: null,
			attempts: 0,
			createdAt: now,
			updatedAt: now,
			finishedAt: null,
			...input,
		};
		warehouseJobs.set(job.id, job);
		return job;
	}),
	getWarehouseProvisioningJob: vi.fn(async (jobId: string, userId: string) => {
		const job = warehouseJobs.get(jobId);
		return job?.userId === userId ? job : null;
	}),
	getWarehouseProvisioningJobById: vi.fn(async (jobId: string) => warehouseJobs.get(jobId) ?? null),
	listStoppedSetupProjectIds: vi.fn(async (userId: string) =>
		[...warehouseJobs.values()]
			.filter((job) => job.userId === userId && ['failed', 'cancelled'].includes(job.status) && job.projectId)
			.map((job) => job.projectId as string),
	),
	getActiveWarehouseProvisioningJobByUser: vi.fn(async (userId: string) => {
		return (
			[...warehouseJobs.values()]
				.reverse()
				.find((job) => job.userId === userId && !['ready', 'failed', 'cancelled'].includes(job.status)) ?? null
		);
	}),
	getActiveWarehouseProvisioningJob: vi.fn(async (userId: string, chatId: string) => {
		return (
			[...warehouseJobs.values()]
				.reverse()
				.find(
					(job) =>
						job.userId === userId &&
						job.onboardingChatId === chatId &&
						!['ready', 'failed', 'cancelled'].includes(job.status),
				) ?? null
		);
	}),
	getLatestWarehouseProvisioningJob: vi.fn(async (userId: string, chatId: string) => {
		return (
			[...warehouseJobs.values()]
				.reverse()
				.find((job) => job.userId === userId && job.onboardingChatId === chatId) ?? null
		);
	}),
	updateWarehouseProvisioningJob: vi.fn(async (jobId: string, changes: Partial<MockWarehouseJob>) => {
		if (controls.failReadyUpdate && changes.status === 'ready') {
			throw new Error('Database unavailable');
		}
		const job = warehouseJobs.get(jobId);
		if (!job || job.status === 'cancelled') {
			return null;
		}
		const updated = { ...job, ...changes, updatedAt: new Date() };
		warehouseJobs.set(jobId, updated);
		return updated;
	}),
	cancelWarehouseProvisioningJob: vi.fn(async (jobId: string, error: string) => {
		const job = warehouseJobs.get(jobId);
		if (!job || ['ready', 'failed', 'cancelled'].includes(job.status)) {
			return null;
		}
		const cancelled = {
			...job,
			status: 'cancelled',
			failedStatus: job.status,
			error,
			encryptedCredentials: null,
			finishedAt: new Date(),
		};
		warehouseJobs.set(jobId, cancelled);
		return cancelled;
	}),
	claimWarehouseProvisioningJob: vi.fn(
		async (jobId: string, workerId: string, statuses: string[], staleBefore: Date) => {
			const job = warehouseJobs.get(jobId);
			if (!job || !statuses.includes(job.status) || (job.lockedAt !== null && job.lockedAt >= staleBefore)) {
				return null;
			}
			const claimed = {
				...job,
				lockedBy: workerId,
				lockedAt: new Date(),
				attempts: job.attempts + 1,
			};
			warehouseJobs.set(jobId, claimed);
			return claimed;
		},
	),
	renewWarehouseProvisioningJobLock: vi.fn(async (jobId: string, workerId: string) => {
		const job = warehouseJobs.get(jobId);
		if (!job || job.lockedBy !== workerId) {
			return false;
		}
		warehouseJobs.set(jobId, { ...job, lockedAt: new Date() });
		return true;
	}),
	releaseWarehouseProvisioningJobLock: vi.fn(async (jobId: string, workerId: string) => {
		const job = warehouseJobs.get(jobId);
		if (job?.lockedBy === workerId) {
			warehouseJobs.set(jobId, { ...job, lockedBy: null, lockedAt: null });
		}
	}),
	releaseStaleWarehouseProvisioningJobContextFileLock: vi.fn(async (jobId: string, staleBefore: Date) => {
		const job = warehouseJobs.get(jobId);
		if (job?.status === 'awaiting_sources' && job.lockedAt && job.lockedAt < staleBefore) {
			warehouseJobs.set(jobId, { ...job, lockedBy: null, lockedAt: null });
		}
	}),
	clearFinishedWarehouseProvisioningCredentials: vi.fn(async (finishedBefore: Date) => {
		for (const job of warehouseJobs.values()) {
			if (['failed', 'cancelled'].includes(job.status) && job.finishedAt && job.finishedAt < finishedBefore) {
				warehouseJobs.set(job.id, { ...job, encryptedCredentials: null });
			}
		}
	}),
	listRecoverableWarehouseProvisioningJobs: vi.fn(async (statuses: string[], staleBefore: Date) =>
		[...warehouseJobs.values()].filter(
			(job) => statuses.includes(job.status) && (job.lockedAt === null || job.lockedAt < staleBefore),
		),
	),
	listAbandonedCancelledWarehouseProvisioningJobs: vi.fn(async (staleBefore: Date) =>
		[...warehouseJobs.values()].filter(
			(job) => job.status === 'cancelled' && job.lockedAt !== null && job.lockedAt < staleBefore,
		),
	),
	clearWarehouseProvisioningJobLock: vi.fn(async (jobId: string) => {
		const job = warehouseJobs.get(jobId);
		if (job) {
			warehouseJobs.set(jobId, { ...job, lockedBy: null, lockedAt: null });
		}
	}),
}));
vi.mock('../../../src/services/project-import.service', () => ({
	createNewProject: vi.fn(),
	createTempProjectDir: vi.fn(),
}));
vi.mock('../../../src/services/project.service', () => ({
	reconcileProjectReadiness: vi.fn(),
}));
vi.mock('../../../src/services/managed-github-repository', () => ({
	deleteManagedGithubRepository: vi.fn(),
	getManagedGithubRepositoryFullName: vi.fn(() => 'nao-org/nao-analytics-owned-project'),
	ManagedGithubConfigurationError: class extends Error {},
	provisionManagedGithubRepository: vi.fn(),
}));
vi.mock('../../../src/services/onboarding/onboarding-rules', () => ({
	generateOnboardingRules: vi.fn(),
}));
vi.mock('../../../src/services/warehouse-credentials', () => ({
	ONBOARDING_GITHUB_REPOSITORY_URL_ENV: 'NAO_ONBOARDING_GITHUB_REPOSITORY_URL',
	saveProjectWarehouseEnvVars: vi.fn(),
}));
vi.mock('../../../src/utils/logger', () => ({
	logger: { error: vi.fn(), warn: vi.fn() },
	serializeError: (error: unknown) => ({
		message: error instanceof Error ? error.message : String(error),
	}),
	describeError: (error: unknown): string => {
		if (!(error instanceof Error)) {
			return String(error);
		}
		return error.cause instanceof Error ? `${error.message} | caused by: ${error.cause.message}` : error.message;
	},
}));
vi.mock('node:child_process', () => ({
	spawn: vi.fn(),
}));

import { spawn } from 'node:child_process';

import { env } from '../../../src/env';
import * as warehouseConnectionCheckQueries from '../../../src/queries/onboarding/warehouse-connection-check.queries';
import * as warehouseProvisioningJobQueries from '../../../src/queries/onboarding/warehouse-provisioning-job.queries';
import * as projectQueries from '../../../src/queries/project.queries';
import * as scheduledJobQueries from '../../../src/queries/scheduled-job.queries';
import {
	deleteManagedGithubRepository,
	getManagedGithubRepositoryFullName,
	ManagedGithubConfigurationError,
	provisionManagedGithubRepository,
} from '../../../src/services/managed-github-repository';
import { generateOnboardingRules } from '../../../src/services/onboarding/onboarding-rules';
import {
	cancelWarehouseProvisioning,
	getLatestWarehouseProvisioningJob,
	getOnboardingWarehouseState,
	getPublicProvisioningError,
	getWarehouseProvisioningJob,
	reconcileWarehouseProvisioningJobs,
	retryWarehouseProvisioning,
	startWarehouseProvisioning,
	submitWarehouseBusinessContext,
	submitWarehouseContextSources,
	validateConfluenceContext,
	validateGithubContext,
	validateNotionContext,
	validateWarehouseCredentials,
	waitForWarehouseSetup,
} from '../../../src/services/onboarding/warehouse-provisioning';
import { reconcileProjectReadiness } from '../../../src/services/project.service';
import { createNewProject, createTempProjectDir } from '../../../src/services/project-import.service';
import { saveProjectWarehouseEnvVars } from '../../../src/services/warehouse-credentials';
import { logger } from '../../../src/utils/logger';

const originalSkipPublishing = env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING;

beforeEach(() => {
	vi.clearAllMocks();
	warehouseJobs.clear();
	contextFileControls.blockCleanup = null;
	controls.failReadyUpdate = false;
	env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING = false;
	controls.isCloud = false;
	vi.mocked(projectQueries.listUserProjects).mockResolvedValue([]);
});

afterEach(() => {
	env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING = originalSkipPublishing;
	vi.clearAllTimers();
	vi.useRealTimers();
	vi.unstubAllGlobals();
});

async function submitContextSources(
	jobId: string,
	contextSources: Parameters<typeof submitWarehouseContextSources>[2] = {},
	businessContext: Parameters<typeof submitWarehouseContextSources>[3] = {},
): Promise<void> {
	await vi.waitFor(async () => {
		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('awaiting_sources');
	});
	await submitWarehouseContextSources(jobId, 'user-1', contextSources, businessContext);
}

describe('warehouse provisioning', () => {
	it('validates credentials before starting provisioning', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					valid: true,
					schemas: [
						{ schema: 'public', tables: ['customers', 'orders'] },
						{ schema: 'warehouse', tables: ['events'] },
					],
				}),
				{
					status: 200,
					headers: { 'Content-Type': 'application/json' },
				},
			),
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			validateWarehouseCredentials('user-1', {
				provider: 'postgres',
				credentials: { host: 'warehouse.example.com', password: 'secret', schemaName: 'public' },
			}),
		).resolves.toEqual({
			valid: true,
			schemas: [
				{ schema: 'public', tables: ['customers', 'orders'] },
				{ schema: 'warehouse', tables: ['events'] },
			],
		});
		expect(fetchMock).toHaveBeenCalledWith(
			expect.stringContaining('/warehouse/validate'),
			expect.objectContaining({ method: 'POST', signal: expect.any(AbortSignal) }),
		);
		expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string).credentials).toMatchObject({
			schema_name: 'public',
		});
		expect(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).toHaveBeenCalledWith({
			userId: 'user-1',
			provider: 'postgres',
			outcome: 'ok',
			error: undefined,
		});
	});

	it('returns a safe error when credential validation fails', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(new Response(null, { status: 422 })));

		await expect(
			validateWarehouseCredentials('user-1', {
				provider: 'postgres',
				credentials: { host: 'warehouse.example.com', password: 'wrong' },
			}),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'The warehouse rejected these credentials. Check them and try again.',
		});
		expect(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).toHaveBeenCalledWith({
			userId: 'user-1',
			provider: 'postgres',
			outcome: 'connection_error',
			error: 'The warehouse rejected these credentials. Check them and try again.',
		});
	});

	it('records missing credentials separately from connection errors', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(
					Response.json(
						{ detail: { code: 'invalid_warehouse_credentials', fields: ['host'] } },
						{ status: 422 },
					),
				),
		);

		await expect(
			validateWarehouseCredentials('user-1', { provider: 'postgres', credentials: { password: 'secret' } }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST', message: 'Could not connect. Check Host.' });
		expect(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'missing_credentials' }),
		);
	});

	it('records a failed check when the validation service cannot be reached', async () => {
		const unreachable = new TypeError('fetch failed');
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(unreachable));

		await expect(
			validateWarehouseCredentials('user-1', { provider: 'postgres', credentials: { host: 'warehouse' } }),
		).rejects.toBe(unreachable);
		expect(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).toHaveBeenCalledWith({
			userId: 'user-1',
			provider: 'postgres',
			outcome: 'connection_error',
			error: 'The connection could not be checked because the validation service failed.',
		});
	});

	it('still answers the user when the connection check cannot be recorded', async () => {
		vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ valid: true, schemas: [] })));
		vi.mocked(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).mockRejectedValueOnce(
			new Error('Database unavailable'),
		);

		await expect(
			validateWarehouseCredentials('user-1', { provider: 'postgres', credentials: { host: 'warehouse' } }),
		).resolves.toEqual({ valid: true, schemas: [] });
	});

	it('validates Notion context without exposing its token', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			Response.json({
				valid: true,
				pages: [{ url: 'https://notion.so/page', title: 'Company context' }],
			}),
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			validateNotionContext({
				apiKey: 'notion-secret',
				pages: ['https://notion.so/page'],
			}),
		).resolves.toEqual({
			valid: true,
			pages: [{ url: 'https://notion.so/page', title: 'Company context' }],
		});
		expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
			api_key: 'notion-secret',
			pages: ['https://notion.so/page'],
		});
	});

	it('returns the actionable Notion validation error', async () => {
		vi.stubGlobal(
			'fetch',
			vi
				.fn()
				.mockResolvedValue(
					Response.json({ detail: "Add the integration from the page's Connections menu." }, { status: 422 }),
				),
		);

		await expect(
			validateNotionContext({
				apiKey: 'notion-secret',
				pages: ['https://notion.so/page'],
			}),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: "Add the integration from the page's Connections menu.",
		});
	});

	it('validates Confluence context without exposing its token', async () => {
		const fetchMock = vi.fn().mockResolvedValue(
			Response.json({
				valid: true,
				pages: [{ url: '123', title: 'Company handbook' }],
			}),
		);
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			validateConfluenceContext({
				baseUrl: 'https://acme.atlassian.net/wiki',
				email: 'person@acme.com',
				apiToken: 'atlassian-secret',
				pages: ['123'],
			}),
		).resolves.toEqual({
			valid: true,
			pages: [{ url: '123', title: 'Company handbook' }],
		});
		expect(JSON.parse(fetchMock.mock.calls[0]?.[1]?.body as string)).toEqual({
			base_url: 'https://acme.atlassian.net/wiki',
			email: 'person@acme.com',
			api_token: 'atlassian-secret',
			pages: ['123'],
		});
	});

	it.each([
		'http://acme.atlassian.net/wiki',
		'https://confluence.internal/wiki',
		'https://acme.atlassian.net.attacker.example/wiki',
	])('rejects non-cloud Confluence URL %s', async (baseUrl) => {
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			validateConfluenceContext({
				baseUrl,
				email: 'person@acme.com',
				apiToken: 'atlassian-secret',
				pages: ['123'],
			}),
		).rejects.toThrow('Enter a Confluence Cloud URL');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('validates a fine-grained token against the selected repository and branch', async () => {
		const fetchMock = vi.fn().mockImplementation(async () => Response.json({}));
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			validateGithubContext({
				repoFullName: 'acme/analytics',
				branch: 'feature/context',
				accessToken: 'github_pat_context-secret',
			}),
		).resolves.toEqual({ valid: true });

		expect(fetchMock.mock.calls.map(([url]) => url)).toEqual([
			'https://api.github.com/repos/acme/analytics/branches?per_page=1',
			'https://api.github.com/repos/acme/analytics/branches/feature%2Fcontext',
		]);
		expect(fetchMock.mock.calls[0]?.[1]?.headers).toMatchObject({
			Authorization: 'Bearer github_pat_context-secret',
		});
	});

	it('does not expose a rejected GitHub token in validation errors', async () => {
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('github_pat_context-secret')));

		const validation = validateGithubContext({
			repoFullName: 'acme/analytics',
			branch: 'main',
			accessToken: 'github_pat_context-secret',
		});

		await expect(validation).rejects.toMatchObject({
			message: 'Could not access this repository and branch. Check the token and its Contents permission.',
		});
		await expect(validation).rejects.not.toThrow('github_pat_context-secret');
	});

	it('points users to the credentials that need checking', async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(
				Response.json(
					{
						detail: {
							code: 'warehouse_connection_failed',
							fields: ['user', 'password'],
						},
					},
					{ status: 422 },
				),
			),
		);

		await expect(
			validateWarehouseCredentials('user-1', {
				provider: 'postgres',
				credentials: { host: 'warehouse.example.com', password: 'wrong' },
			}),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Could not connect. Check Username and Password.',
		});
	});

	it.each([
		{ name: 'a loopback address', credentials: { host: '127.0.0.1', port: 5432, password: 'secret' } },
		{ name: 'the cloud metadata address', credentials: { serverHostname: 'https://169.254.169.254/sql' } },
		{ name: 'a unix socket path', credentials: { host: '/var/run/postgresql', password: 'secret' } },
		{
			name: 'a loopback address behind connection-string syntax',
			credentials: { host: '127.0.0.1,1433;APP=x@1.1.1.1' },
		},
	])('refuses $name as a warehouse host on nao Cloud, before any connection', async ({ credentials }) => {
		controls.isCloud = true;
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);
		const connection = { provider: 'postgres' as const, credentials };

		await expect(validateWarehouseCredentials('user-1', connection)).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			startWarehouseProvisioning({ userId: 'user-1', orgId: 'org-1', projectName: 'analytics', ...connection }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });

		expect(fetchMock).not.toHaveBeenCalled();
		expect(warehouseJobs.size).toBe(0);
		expect(warehouseConnectionCheckQueries.createWarehouseConnectionCheck).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'user-1', outcome: 'connection_error' }),
		);
	});

	it.each(['mssql', 'mysql', 'postgres', 'redshift'] as const)(
		'lets nao Cloud reach a private %s warehouse through a public SSH bastion',
		async (provider) => {
			controls.isCloud = true;
			controls.lookup.mockResolvedValue([{ address: '93.184.216.34' }]);
			vi.stubGlobal('fetch', vi.fn().mockResolvedValue(Response.json({ valid: true, schemas: [] })));
			const connection = {
				provider,
				credentials: {
					host: '10.0.1.5',
					sshTunnel: { sshHost: 'bastion.example.com' },
				},
			};

			await expect(validateWarehouseCredentials('user-1', connection)).resolves.toEqual({
				valid: true,
				schemas: [],
			});

			vi.useFakeTimers();
			await expect(
				startWarehouseProvisioning({
					userId: 'user-1',
					orgId: 'org-1',
					projectName: 'analytics',
					...connection,
				}),
			).resolves.toMatchObject({ status: 'queued' });

			expect(controls.lookup).toHaveBeenCalledTimes(2);
			expect(controls.lookup).toHaveBeenCalledWith('bastion.example.com', { all: true });
		},
	);

	it.each(['mssql', 'mysql', 'postgres', 'redshift'] as const)(
		'refuses a private SSH bastion for %s on nao Cloud before any connection',
		async (provider) => {
			controls.isCloud = true;
			const fetchMock = vi.fn();
			vi.stubGlobal('fetch', fetchMock);
			const connection = {
				provider,
				credentials: {
					host: '10.0.1.5',
					sshTunnel: { sshHost: '127.0.0.1' },
				},
			};

			await expect(validateWarehouseCredentials('user-1', connection)).rejects.toMatchObject({
				code: 'BAD_REQUEST',
				message: expect.stringContaining('SSH bastion'),
			});
			await expect(
				startWarehouseProvisioning({
					userId: 'user-1',
					orgId: 'org-1',
					projectName: 'analytics',
					...connection,
				}),
			).rejects.toMatchObject({ code: 'BAD_REQUEST' });

			expect(fetchMock).not.toHaveBeenCalled();
			expect(warehouseJobs.size).toBe(0);
		},
	);

	it.each([
		{ instance: 'nao Cloud', isCloud: true, host: 'warehouse.example.com' },
		{ instance: 'a self-hosted instance, on its private network', isCloud: false, host: '10.0.0.12' },
	])('lets $instance reach the warehouse at $host', async ({ isCloud, host }) => {
		controls.isCloud = isCloud;
		controls.lookup.mockResolvedValue([{ address: '93.184.216.34' }]);
		vi.stubGlobal(
			'fetch',
			vi.fn().mockResolvedValue(new Response(JSON.stringify({ valid: true, schemas: [] }), { status: 200 })),
		);

		await expect(
			validateWarehouseCredentials('user-1', { provider: 'postgres', credentials: { host, password: 'secret' } }),
		).resolves.toEqual({ valid: true, schemas: [] });
	});

	it('exposes queued job state only to its owner without leaking credentials', async () => {
		vi.useFakeTimers();

		const { jobId, status } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'super-secret',
			},
		});

		expect(status).toBe('queued');
		expect(await getWarehouseProvisioningJob(jobId, 'user-1')).toEqual({
			id: jobId,
			provider: 'postgres',
			status: 'queued',
			failedStatus: null,
			projectId: null,
			projectName: 'analytics',
			logs: null,
			error: null,
			warnings: null,
			cause: null,
			businessContextProvided: false,
			canRetry: false,
		});
		expect(await getWarehouseProvisioningJob(jobId, 'another-user')).toBeNull();
		expect(JSON.stringify(await getWarehouseProvisioningJob(jobId, 'user-1'))).not.toContain('super-secret');
	});

	it('restores the latest failed job for an onboarding chat', async () => {
		vi.useFakeTimers();

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			onboardingChatId: 'chat-1',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				password: 'super-secret',
				schemaName: 'public',
			},
		});
		await warehouseProvisioningJobQueries.updateWarehouseProvisioningJob(jobId, {
			status: 'failed',
			logs: 'Sync failed',
			error: 'nao sync failed. Check the logs for details.',
		});

		await expect(getLatestWarehouseProvisioningJob('user-1', 'chat-1')).resolves.toMatchObject({
			id: jobId,
			status: 'failed',
			logs: 'Sync failed',
		});
		await expect(getLatestWarehouseProvisioningJob('another-user', 'chat-1')).resolves.toBeNull();
	});

	it('rejects concurrent provisioning jobs for the same user', async () => {
		vi.useFakeTimers();
		const input = {
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres' as const,
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		};

		const results = await Promise.allSettled([
			startWarehouseProvisioning(input),
			startWarehouseProvisioning(input),
		]);

		expect(results.filter((result) => result.status === 'fulfilled')).toHaveLength(1);
		expect(results.filter((result) => result.status === 'rejected')).toHaveLength(1);
	});

	it('starts a new setup right after a failed one', async () => {
		const input = {
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres' as const,
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		};
		const { jobId } = await startWarehouseProvisioning(input);
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, { ...job, status: 'failed', finishedAt: new Date() });

		await expect(startWarehouseProvisioning(input)).resolves.toMatchObject({ status: 'queued' });
	});

	it('rejects provisioning when the user already has a connected project', async () => {
		const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'connected-project-'));
		fs.writeFileSync(
			path.join(projectPath, 'nao_config.yaml'),
			'databases:\n  - name: warehouse\n    type: postgres\n',
		);
		vi.mocked(projectQueries.listUserProjects).mockResolvedValue([{ id: 'project-1', path: projectPath }] as never);

		try {
			await expect(
				startWarehouseProvisioning({
					userId: 'user-1',
					orgId: 'org-1',
					projectName: 'analytics',
					provider: 'postgres',
					credentials: { host: 'warehouse.example.com', password: 'secret' },
				}),
			).rejects.toMatchObject({ code: 'CONFLICT' });
		} finally {
			fs.rmSync(projectPath, { recursive: true, force: true });
		}
	});

	it('allows provisioning when an imported project has no database', async () => {
		vi.useFakeTimers();
		const projectPath = fs.mkdtempSync(path.join(os.tmpdir(), 'unconnected-project-'));
		fs.writeFileSync(path.join(projectPath, 'nao_config.yaml'), 'project_name: analytics\n');
		vi.mocked(projectQueries.listUserProjects).mockResolvedValue([{ id: 'project-1', path: projectPath }] as never);

		try {
			await expect(
				startWarehouseProvisioning({
					userId: 'user-1',
					orgId: 'org-1',
					projectName: 'analytics',
					provider: 'postgres',
					credentials: { host: 'warehouse.example.com', password: 'secret' },
				}),
			).resolves.toMatchObject({ status: 'queued' });
		} finally {
			fs.rmSync(projectPath, { recursive: true, force: true });
		}
	});

	it('ignores the project of a cancelled setup that is still being rolled back', async () => {
		const input = {
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres' as const,
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		};
		const { jobId } = await startWarehouseProvisioning(input);
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, { ...job, status: 'cancelled', projectId: 'project-1', finishedAt: new Date() });
		vi.mocked(projectQueries.listUserProjects).mockResolvedValue([{ id: 'project-1' }] as never);

		await expect(startWarehouseProvisioning(input)).resolves.toMatchObject({ status: 'queued' });
	});

	it('rolls back a registered project when credential storage fails', async () => {
		const registeredProjectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-project-test-'));
		vi.mocked(projectQueries.getProjectByOrgAndName).mockResolvedValue(null);
		vi.mocked(createTempProjectDir).mockReturnValue(
			fs.mkdtempSync(path.join(os.tmpdir(), 'warehouse-onboarding-test-')),
		);
		vi.mocked(createNewProject).mockResolvedValue({
			projectId: 'project-1',
			projectName: 'analytics',
			status: 'created',
		});
		vi.mocked(projectQueries.getProjectById).mockResolvedValue({
			id: 'project-1',
			projectName: 'analytics',
			path: registeredProjectDirectory,
		} as never);
		vi.mocked(saveProjectWarehouseEnvVars).mockRejectedValue(new Error('Credential storage failed'));
		vi.mocked(projectQueries.deleteProject).mockResolvedValue();
		vi.mocked(scheduledJobQueries.deleteJobByUniqueKey).mockResolvedValue();
		vi.mocked(spawn).mockImplementation((_command, args, options) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			createSyncedTable(args, options?.cwd);
			queueMicrotask(() => {
				child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
				child.emit('close', 0);
			});
			return child as never;
		});
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementation(
				async () =>
					new Response(
						JSON.stringify({
							database_config: { type: 'postgres' },
							env_vars: { POSTGRES_PASSWORD: 'secret' },
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } },
					),
			),
		);

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		await submitContextSources(jobId);

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('failed');
		});
		expect(warehouseJobs.get(jobId)).toMatchObject({
			failedStatus: 'registering',
			errorDetail: 'Credential storage failed',
		});
		const [creationInput] = vi.mocked(createNewProject).mock.calls[0];
		expect(creationInput.projectId).toEqual(expect.any(String));
		expect(warehouseProvisioningJobQueries.updateWarehouseProvisioningJob).toHaveBeenCalledWith(jobId, {
			status: 'registering',
		});
		expect(scheduledJobQueries.deleteJobByUniqueKey).toHaveBeenCalledWith('context.recommendations:project-1');
		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-1');
		expect(fs.existsSync(registeredProjectDirectory)).toBe(false);
	});

	it('fails before registering a project when no selected tables were synced', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-empty');
		vi.mocked(spawn).mockImplementation((_command, args) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			queueMicrotask(() => {
				child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
				child.emit('close', 0);
			});
			return child as never;
		});

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		await submitContextSources(jobId);

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('failed');
		});
		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.error).toBe(
			'None of the selected tables were synced. They may have been renamed, removed, or become inaccessible.',
		);
		expect(createNewProject).not.toHaveBeenCalled();
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('finalizes in the background after sync and context are both ready', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-2');

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			onboardingChatId: 'chat-1',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		await submitContextSources(jobId, {}, { additionalContext: 'A bicycle rental company.' });

		await expect(
			submitWarehouseBusinessContext('user-1', 'chat-1', {
				businessContext: {},
				modelSelection: { provider: 'openai', modelId: 'gpt-4o-mini' },
				modelProjectId: 'example-project',
			}),
		).resolves.toEqual({ jobId, status: 'syncing' });

		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('syncing');
		expect(generateOnboardingRules).not.toHaveBeenCalled();

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('ready');
		});
		expect(generateOnboardingRules).toHaveBeenCalledWith(
			'project-2',
			{ additionalContext: 'A bicycle rental company.' },
			{ provider: 'openai', modelId: 'gpt-4o-mini' },
			'example-project',
			'user-1',
		);
		expect(provisionManagedGithubRepository).toHaveBeenCalledWith({
			projectId: 'project-2',
			projectName: 'analytics',
			projectDir: registeredProjectDirectory,
		});
		expect(saveProjectWarehouseEnvVars).toHaveBeenCalledWith('project-2', 'postgres', 'postgres', {
			POSTGRES_PASSWORD: 'secret',
		});
		expect(reconcileProjectReadiness).toHaveBeenCalledWith('project-2');
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('continues warehouse setup when an optional context source fails to sync', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-context-warning');
		vi.mocked(spawn).mockImplementation((_command, args, options) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			createSyncedTable(args, options?.cwd);
			queueMicrotask(() => {
				if (args?.includes('notion')) {
					child.stderr.emit('data', Buffer.from('Notion dependency is unavailable'));
					child.emit('close', 1);
				} else {
					child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
					child.emit('close', 0);
				}
			});
			return child as never;
		});

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		await submitContextSources(jobId, {
			notion: {
				apiKey: 'notion-secret',
				pages: ['https://notion.so/company-context'],
			},
		});

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('awaiting_context');
		});
		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.warnings).toEqual([
			{
				source: 'notion',
				message: 'Notion could not be synced. Warehouse setup continued without it.',
			},
		]);
		expect(createNewProject).toHaveBeenCalledOnce();
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('reaches ready without publishing when managed GitHub publishing is skipped', async () => {
		env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING = true;
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-skip-publishing');
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);

		await submitWarehouseBusinessContext('user-1', 'chat-1', {
			businessContext: { additionalContext: 'A bicycle rental company.' },
			modelSelection: { provider: 'openai', modelId: 'gpt-4o-mini' },
			modelProjectId: 'example-project',
		});

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('ready');
		});
		expect(provisionManagedGithubRepository).not.toHaveBeenCalled();
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('deletes a newly created managed repository when the final database update fails', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-publish-failure');
		controls.failReadyUpdate = true;

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			onboardingChatId: 'chat-1',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		await submitContextSources(jobId);

		await submitWarehouseBusinessContext('user-1', 'chat-1', {
			businessContext: { additionalContext: 'A bicycle rental company.' },
			modelSelection: { provider: 'openai', modelId: 'gpt-4o-mini' },
			modelProjectId: 'example-project',
		});

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('failed');
		});
		expect(reconcileProjectReadiness).not.toHaveBeenCalledWith('project-publish-failure');
		expect(deleteManagedGithubRepository).toHaveBeenCalledWith('nao-org/nao-analytics-project');
		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-publish-failure');
		expect(fs.existsSync(registeredProjectDirectory)).toBe(false);
	});

	it.each([
		{
			case: 'its GitHub App configuration is wrong',
			publishingError: new ManagedGithubConfigurationError(
				'Failed to create installation token: GitHub returned 401 (A JSON web token could not be decoded)',
			),
			error: "Your warehouse connection works, but nao could not save the project because of a configuration problem on nao's side. Your connection details are not the problem. Contact the nao team: a retry will fail until they fix it.",
		},
		{
			case: 'GitHub is unavailable',
			publishingError: new Error('GitHub API request timed out. Please try again.'),
			error: 'Your warehouse connection works, but nao could not save the project. Your connection details are not the problem. Please try again in a few minutes.',
		},
	])('tells the user that nao could not publish the project when $case', async ({ publishingError, error }) => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-unpublished');
		vi.mocked(provisionManagedGithubRepository).mockRejectedValue(publishingError);
		vi.mocked(projectQueries.deleteProject).mockResolvedValue();
		vi.mocked(scheduledJobQueries.deleteJobByUniqueKey).mockResolvedValue();

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			onboardingChatId: 'chat-1',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		await submitWarehouseBusinessContext('user-1', 'chat-1', {
			businessContext: {},
			modelSelection: { provider: 'openai', modelId: 'gpt-4o-mini' },
			modelProjectId: 'example-project',
		});
		await submitContextSources(jobId);

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('failed');
		});
		expect(warehouseJobs.get(jobId)).toMatchObject({
			failedStatus: 'publishing',
			error,
			errorDetail: `Project publishing failed | caused by: ${publishingError.message}`,
		});
		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-unpublished');
		expect(fs.existsSync(registeredProjectDirectory)).toBe(false);
	});

	it('restores environment references after init before registering the project', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-safe-config');
		let registeredConfig = '';
		vi.mocked(createNewProject).mockImplementation(async ({ sourceDir }) => {
			registeredConfig = fs.readFileSync(path.join(sourceDir, 'nao_config.yaml'), 'utf8');
			return {
				projectId: 'project-safe-config',
				projectName: 'analytics',
				status: 'created',
			};
		});
		vi.mocked(spawn).mockImplementation((_command, args, options) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			if (args?.[0] === 'init') {
				fs.writeFileSync(
					path.join(String(options?.cwd), 'nao_config.yaml'),
					'project_name: analytics\ndatabases:\n  - type: postgres\n    password: super-secret\n',
				);
			}
			createSyncedTable(args, options?.cwd);
			queueMicrotask(() => {
				child.stdout.emit(
					'data',
					Buffer.from(
						args?.[0] === 'sync'
							? 'Cloning https://x-access-token:github_pat_context-secret@github.com/acme/analytics.git\n'
							: `Running nao ${args?.[0]}\n`,
					),
				);
				child.emit('close', 0);
			});
			return child as never;
		});
		vi.stubGlobal(
			'fetch',
			vi.fn().mockImplementation(
				async () =>
					new Response(
						JSON.stringify({
							database_config: {
								type: 'postgres',
								password: "${{ env('NAO_ONBOARDING_POSTGRES_PASSWORD') }}",
							},
							env_vars: { NAO_ONBOARDING_POSTGRES_PASSWORD: '"super-secret"' },
						}),
						{ status: 200, headers: { 'Content-Type': 'application/json' } },
					),
			),
		);

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { password: 'super-secret' },
			tableSelection: {
				mode: 'selected',
				schemas: ['archive*'],
				tables: [
					{ schema: 'analytics', table: 'orders' },
					{ schema: 'analytics', table: 'customers' },
					{ schema: 'sales*', table: 'forecast?' },
				],
			},
		});
		await submitContextSources(jobId, {
			notion: {
				apiKey: 'notion-secret',
				pages: ['https://notion.so/company-context'],
			},
			confluence: {
				baseUrl: 'https://acme.atlassian.net/wiki',
				email: 'person@acme.com',
				apiToken: 'confluence-secret',
				pages: ['123'],
			},
			github: {
				repoFullName: 'acme/analytics',
				branch: 'main',
				accessToken: 'github_pat_context-secret',
			},
		});

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('awaiting_context');
		});
		expect(warehouseJobs.get(jobId)?.attempts).toBe(0);
		expect(vi.mocked(spawn).mock.calls.map(([, args]) => args)).toEqual([
			['init', '--yes'],
			['debug'],
			['sync', '--provider', 'databases'],
			['sync', '--provider', 'notion'],
			['sync', '--provider', 'confluence'],
			['sync', '--provider', 'repositories'],
		]);
		expect(registeredConfig).toContain('project_name: analytics');
		expect(registeredConfig).toContain('name: postgres');
		expect(registeredConfig).toContain('templates:');
		expect(registeredConfig).toContain('- columns');
		expect(registeredConfig).toContain('- preview');
		expect(registeredConfig).toContain("env('NAO_ONBOARDING_POSTGRES_PASSWORD')");
		expect(registeredConfig).not.toContain('super-secret');
		expect(registeredConfig).toContain("env('NAO_ONBOARDING_NOTION_API_KEY')");
		expect(registeredConfig).not.toContain('notion-secret');
		expect(registeredConfig).toContain("env('NAO_ONBOARDING_CONFLUENCE_API_TOKEN')");
		expect(registeredConfig).not.toContain('confluence-secret');
		expect(registeredConfig).toContain("env('NAO_ONBOARDING_GITHUB_REPOSITORY_URL')");
		expect(registeredConfig).not.toContain('github_pat_context-secret');
		expect(
			(
				yaml.load(registeredConfig) as {
					databases: Array<{ include: string[] }>;
					notion: { pages: string[] };
				}
			).databases[0]?.include,
		).toEqual(['archive[*].*', 'analytics.orders', 'analytics.customers', 'sales[*].forecast[?]']);
		expect(
			(
				yaml.load(registeredConfig) as {
					notion: { pages: string[] };
				}
			).notion.pages,
		).toEqual(['https://notion.so/company-context']);
		expect(
			(
				yaml.load(registeredConfig) as {
					confluence: { base_url: string; deployment: string; email: string; pages: string[] };
				}
			).confluence,
		).toMatchObject({
			base_url: 'https://acme.atlassian.net/wiki',
			deployment: 'cloud',
			email: 'person@acme.com',
			pages: ['123'],
		});
		expect(
			(
				yaml.load(registeredConfig) as {
					repos: Array<{ name: string; url: string; branch: string }>;
				}
			).repos,
		).toEqual([
			{
				name: 'acme-analytics',
				url: "${{ env('NAO_ONBOARDING_GITHUB_REPOSITORY_URL') }}",
				branch: 'main',
			},
		]);
		expect(saveProjectWarehouseEnvVars).toHaveBeenCalledWith(
			'project-safe-config',
			'postgres',
			'postgres',
			expect.objectContaining({
				NAO_ONBOARDING_NOTION_API_KEY: '"notion-secret"',
				NAO_ONBOARDING_CONFLUENCE_API_TOKEN: '"confluence-secret"',
				NAO_ONBOARDING_GITHUB_REPOSITORY_URL:
					'"https://x-access-token:github_pat_context-secret@github.com/acme/analytics.git"',
			}),
			{
				githubConnection: {
					repoFullName: 'acme/analytics',
					accessToken: 'github_pat_context-secret',
				},
			},
		);
		expect(warehouseJobs.get(jobId)?.logs).toContain('Cloning [REDACTED:NAO_ONBOARDING_GITHUB_REPOSITORY_URL]');
		expect(warehouseJobs.get(jobId)?.logs).not.toContain('github_pat_context-secret');
		expect(JSON.stringify(await getWarehouseProvisioningJob(jobId, 'user-1'))).not.toContain(
			'github_pat_context-secret',
		);
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('fails and rolls back finalization when the onboarding model is unavailable', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-3');
		vi.mocked(projectQueries.deleteProject).mockResolvedValue();
		vi.mocked(scheduledJobQueries.deleteJobByUniqueKey).mockResolvedValue();

		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			onboardingChatId: 'chat-1',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		await submitContextSources(jobId);

		await submitWarehouseBusinessContext('user-1', 'chat-1', {
			businessContext: {},
			modelProjectId: 'example-project',
		});

		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('failed');
		});
		expect(generateOnboardingRules).not.toHaveBeenCalled();
		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-3');
		expect(fs.existsSync(registeredProjectDirectory)).toBe(false);
	});

	it('recovers an abandoned queued job and only lets one worker claim it', async () => {
		vi.useFakeTimers();
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-recovered');
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});

		await Promise.all([reconcileWarehouseProvisioningJobs(), reconcileWarehouseProvisioningJobs()]);

		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('awaiting_sources');
		expect(spawn).toHaveBeenCalledTimes(2);
		const temporaryDirectory = warehouseJobs.get(jobId)?.temporaryDirectory;
		if (temporaryDirectory) {
			fs.rmSync(temporaryDirectory, { recursive: true, force: true });
		}
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('releases a stale context-file lock while the temporary project still exists', async () => {
		vi.useFakeTimers();
		const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'warehouse-onboarding-locked-'));
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'awaiting_sources',
			temporaryDirectory,
			lockedBy: 'context-files:abandoned',
			lockedAt: new Date(Date.now() - 5 * 60_000 - 1),
		});

		await reconcileWarehouseProvisioningJobs();

		expect(warehouseJobs.get(jobId)).toMatchObject({
			status: 'awaiting_sources',
			temporaryDirectory,
			lockedBy: null,
			lockedAt: null,
		});
		expect(spawn).not.toHaveBeenCalled();
		fs.rmSync(temporaryDirectory, { recursive: true, force: true });
	});

	it('recreates a missing temporary project while awaiting context sources', async () => {
		vi.useFakeTimers();
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-recovered');
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'awaiting_sources',
			temporaryDirectory: path.join(os.tmpdir(), `missing-warehouse-onboarding-${crypto.randomUUID()}`),
		});
		vi.mocked(warehouseProvisioningJobQueries.updateWarehouseProvisioningJob).mockClear();
		vi.mocked(warehouseProvisioningJobQueries.releaseWarehouseProvisioningJobLock).mockClear();

		await reconcileWarehouseProvisioningJobs();

		const recoveredJob = warehouseJobs.get(jobId);
		expect(recoveredJob).toMatchObject({
			status: 'awaiting_sources',
			attempts: 0,
		});
		expect(recoveredJob?.temporaryDirectory).toBeTruthy();
		expect(fs.existsSync(recoveredJob!.temporaryDirectory!)).toBe(true);
		expect(spawn).toHaveBeenCalledTimes(2);
		const awaitingSourcesUpdateIndex = vi
			.mocked(warehouseProvisioningJobQueries.updateWarehouseProvisioningJob)
			.mock.calls.findIndex(([, changes]) => changes.status === 'awaiting_sources');
		const awaitingSourcesUpdateOrder = vi.mocked(warehouseProvisioningJobQueries.updateWarehouseProvisioningJob)
			.mock.invocationCallOrder[awaitingSourcesUpdateIndex];
		const releaseOrder = vi
			.mocked(warehouseProvisioningJobQueries.releaseWarehouseProvisioningJobLock)
			.mock.invocationCallOrder.at(-1);
		expect(awaitingSourcesUpdateOrder).toBeDefined();
		expect(releaseOrder).toBeDefined();
		expect(awaitingSourcesUpdateOrder!).toBeLessThan(releaseOrder!);
		fs.rmSync(recoveredJob!.temporaryDirectory!, { recursive: true, force: true });
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('fails an abandoned job after its retry budget is exhausted', async () => {
		vi.useFakeTimers();
		const temporaryDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'warehouse-onboarding-exhausted-'));
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'syncing',
			attempts: 5,
			temporaryDirectory,
		});

		await reconcileWarehouseProvisioningJobs();

		expect(warehouseJobs.get(jobId)).toMatchObject({
			status: 'failed',
			failedStatus: 'syncing',
			attempts: 5,
			encryptedCredentials: expect.any(String),
			temporaryDirectory: null,
			error: 'Warehouse setup stopped unexpectedly several times. Please try again.',
			errorDetail: expect.stringContaining('Abandoned 5 times while syncing'),
		});
		expect(fs.existsSync(temporaryDirectory)).toBe(false);
		expect(spawn).not.toHaveBeenCalled();
	});

	it('deletes the managed repository when skipped publishing recovers an exhausted publishing job', async () => {
		vi.useFakeTimers();
		env.CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING = true;
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'publishing',
			attempts: 5,
			projectId: 'owned-project',
			encryptedCredentials: null,
		});
		vi.mocked(projectQueries.deleteProject).mockResolvedValue();
		vi.mocked(scheduledJobQueries.deleteJobByUniqueKey).mockResolvedValue();

		await reconcileWarehouseProvisioningJobs();

		expect(getManagedGithubRepositoryFullName).toHaveBeenCalledWith({
			projectId: 'owned-project',
			projectName: 'analytics',
		});
		expect(deleteManagedGithubRepository).toHaveBeenCalledWith('nao-org/nao-analytics-owned-project');
		expect(warehouseJobs.get(jobId)?.status).toBe('failed');
	});

	it('only rolls back the project ID owned by a recovering registration job', async () => {
		vi.useFakeTimers();
		const ownedProjectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-project-owned-'));
		const otherProjectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-project-other-'));
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: { host: 'warehouse.example.com', password: 'secret' },
		});
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'registering',
			projectId: 'owned-project',
			encryptedCredentials: null,
		});
		vi.mocked(projectQueries.getProjectById).mockResolvedValue({
			id: 'owned-project',
			projectName: 'analytics',
			path: ownedProjectDirectory,
		} as never);
		vi.mocked(projectQueries.getProjectByOrgAndName).mockResolvedValue({
			id: 'other-project',
			projectName: 'analytics',
			path: otherProjectDirectory,
		} as never);
		vi.mocked(projectQueries.deleteProject).mockResolvedValue();
		vi.mocked(scheduledJobQueries.deleteJobByUniqueKey).mockResolvedValue();

		await reconcileWarehouseProvisioningJobs();

		expect(projectQueries.deleteProject).toHaveBeenCalledWith('owned-project');
		expect(projectQueries.deleteProject).not.toHaveBeenCalledWith('other-project');
		expect(projectQueries.getProjectByOrgAndName).not.toHaveBeenCalled();
		expect(fs.existsSync(ownedProjectDirectory)).toBe(false);
		expect(fs.existsSync(otherProjectDirectory)).toBe(true);
		fs.rmSync(otherProjectDirectory, { recursive: true, force: true });
	});

	it('resumes abandoned finalization from its persisted context', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-finalization-recovery');
		const { jobId } = await startWarehouseProvisioning({
			userId: 'user-1',
			orgId: 'org-1',
			projectName: 'analytics',
			provider: 'postgres',
			credentials: {
				host: 'warehouse.example.com',
				port: 5432,
				database: 'analytics',
				user: 'nao',
				password: 'secret',
			},
		});
		await submitContextSources(jobId);

		await vi.waitFor(() => {
			expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context');
			expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull();
		});
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull());
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, {
			...job,
			status: 'finalizing',
			businessContext: { additionalContext: 'A bicycle rental company.' },
			modelSelection: { provider: 'openai', modelId: 'gpt-4o-mini' },
			modelProjectId: 'example-project',
		});

		await reconcileWarehouseProvisioningJobs();

		expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('ready');
		expect(generateOnboardingRules).toHaveBeenCalledWith(
			'project-finalization-recovery',
			{ additionalContext: 'A bicycle rental company.' },
			{ provider: 'openai', modelId: 'gpt-4o-mini' },
			'example-project',
			'user-1',
		);
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('retries a stopped setup with its stored credentials and business context', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		const failedJob = markJobFailed(jobId, {
			businessContext: { additionalContext: 'A bicycle rental company.' },
			modelProjectId: 'example-project',
		});

		const retriedJob = await retryWarehouseProvisioning('user-1', 'chat-1');

		expect(retriedJob).toMatchObject({ status: 'queued', provider: 'postgres', businessContextProvided: true });
		expect(warehouseJobs.get(retriedJob.id)).toMatchObject({
			onboardingChatId: 'chat-1',
			encryptedCredentials: failedJob.encryptedCredentials,
			businessContext: { additionalContext: 'A bicycle rental company.' },
			modelProjectId: 'example-project',
		});
		expect(warehouseJobs.get(jobId)?.encryptedCredentials).toBeNull();
	});

	it('keeps the context of a retried setup when its business context step is skipped', async () => {
		const firstProjectDirectory = mockSuccessfulProvisioning('project-first-attempt');
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(
			jobId,
			{ notion: { apiKey: 'notion-secret', pages: ['https://notion.so/company-context'] } },
			{ additionalContext: 'A bicycle rental company.' },
		);
		await vi.waitFor(async () => {
			expect((await getWarehouseProvisioningJob(jobId, 'user-1'))?.status).toBe('awaiting_context');
		});
		markJobFailed(jobId);
		const retriedProjectDirectory = mockSuccessfulProvisioning('project-retried');

		const retriedJob = await retryWarehouseProvisioning('user-1', 'chat-1');
		await submitContextSources(retriedJob.id);

		await vi.waitFor(() => {
			expect(saveProjectWarehouseEnvVars).toHaveBeenCalledWith(
				'project-retried',
				'postgres',
				'postgres',
				expect.objectContaining({ NAO_ONBOARDING_NOTION_API_KEY: '"notion-secret"' }),
			);
		});
		expect(warehouseJobs.get(retriedJob.id)?.businessContext).toEqual({
			additionalContext: 'A bicycle rental company.',
		});
		fs.rmSync(firstProjectDirectory, { recursive: true, force: true });
		fs.rmSync(retriedProjectDirectory, { recursive: true, force: true });
	});

	it('asks for the connection details again when a stopped setup no longer stores them', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId, { encryptedCredentials: null });

		await expect(retryWarehouseProvisioning('user-1', 'chat-1')).rejects.toMatchObject({
			code: 'PRECONDITION_FAILED',
		});
	});

	it('clears the stored credentials of stopped setups after the retention period', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId, { finishedAt: new Date(Date.now() - 2 * 60 * 60_000) });

		await reconcileWarehouseProvisioningJobs();

		expect(warehouseJobs.get(jobId)?.encryptedCredentials).toBeNull();
	});

	it('reports a stopped setup to the agent with its error and logs', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId, {
			failedStatus: 'debugging',
			error: 'nao debug failed. Check the logs for details.',
			logs: 'password authentication failed for user "nao"',
		});

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toEqual({
			outcome: 'failed',
			setup: {
				provider: 'postgres',
				status: 'failed',
				failedStatus: 'debugging',
				error: 'nao debug failed. Check the logs for details.',
				cause: null,
				logs: 'password authentication failed for user "nao"',
				businessContextProvided: false,
				canRetry: true,
			},
		});
	});

	it('reports the technical cause instead of stale command logs when a later step stops the setup', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId, {
			failedStatus: 'publishing',
			error: 'Your warehouse connection works, but nao could not save the project.',
			errorDetail:
				'Project publishing failed | caused by: Failed to create installation token: GitHub returned 401',
			logs: 'Synced 12 tables',
		});

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toMatchObject({
			outcome: 'failed',
			setup: {
				failedStatus: 'publishing',
				cause: 'Project publishing failed | caused by: Failed to create installation token: GitHub returned 401',
				logs: null,
			},
		});
		await expect(getLatestWarehouseProvisioningJob('user-1', 'chat-1')).resolves.toMatchObject({
			cause: 'Project publishing failed | caused by: Failed to create installation token: GitHub returned 401',
		});
	});

	it('leaves the cause of a failed command to its logs', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId, {
			failedStatus: 'syncing',
			errorDetail: 'nao sync failed: password authentication failed for user "nao"',
			logs: 'password authentication failed for user "nao"',
		});

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toMatchObject({
			setup: { cause: null, logs: 'password authentication failed for user "nao"' },
		});
	});

	it('keeps the cause of a setup whose workers stopped while a command was running', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		const errorDetail =
			'Abandoned 5 times while syncing: each worker stopped before finishing, for example on a server restart.';
		markJobFailed(jobId, {
			failedStatus: 'syncing',
			error: 'Warehouse setup stopped unexpectedly several times. Please try again.',
			errorDetail,
			logs: 'Synced 12 tables',
		});

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toMatchObject({
			setup: { cause: errorDetail, logs: 'Synced 12 tables' },
		});
	});

	it('reports a verified connection while the business context card is shown', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		await warehouseProvisioningJobQueries.updateWarehouseProvisioningJob(jobId, { status: 'awaiting_sources' });

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toMatchObject({
			outcome: 'connection_verified',
		});
	});

	it('hands setups started before the business context card back to the agent', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		await warehouseProvisioningJobQueries.updateWarehouseProvisioningJob(jobId, {
			status: 'awaiting_context',
			businessContext: null,
		});

		await expect(waitForWarehouseSetup('user-1', 'chat-1')).resolves.toMatchObject({
			outcome: 'connection_verified',
			setup: { status: 'awaiting_context', businessContextProvided: false },
		});
	});

	it('stops waiting for the setup when the agent run is aborted', async () => {
		vi.useFakeTimers();
		await startOnboardingSetup();
		const controller = new AbortController();
		controller.abort();

		await expect(waitForWarehouseSetup('user-1', 'chat-1', controller.signal)).resolves.toMatchObject({
			outcome: 'running',
			setup: { status: 'queued' },
		});
	});

	it('keeps business context given to a stopped setup for its retry', async () => {
		vi.useFakeTimers();
		const { jobId } = await startOnboardingSetup();
		markJobFailed(jobId);

		await expect(
			submitWarehouseBusinessContext('user-1', 'chat-1', {
				businessContext: { additionalContext: 'A bicycle rental company.' },
				modelProjectId: 'example-project',
			}),
		).rejects.toThrow('The business context was saved and will be used when the setup is retried.');
		expect(warehouseJobs.get(jobId)?.businessContext).toEqual({ additionalContext: 'A bicycle rental company.' });
	});

	it('cancels a setup waiting for business context and rolls back its project', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-cancelled');
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => {
			expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context');
			expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull();
		});

		await expect(cancelWarehouseProvisioning('user-1')).resolves.toBe(true);

		expect(warehouseJobs.get(jobId)).toMatchObject({
			status: 'cancelled',
			failedStatus: 'awaiting_context',
			encryptedCredentials: null,
		});
		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-cancelled');
		await expect(startOnboardingSetup()).resolves.toMatchObject({ status: 'queued' });
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('rolls back a setup cancelled while waiting for business context before its worker released the lock', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-late-cancel');
		let releaseCleanup!: () => void;
		contextFileControls.blockCleanup = new Promise((resolve) => {
			releaseCleanup = resolve;
		});
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => {
			expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context');
			expect(warehouseJobs.get(jobId)?.lockedBy).not.toBeNull();
		});

		await expect(cancelWarehouseProvisioning('user-1')).resolves.toBe(true);
		expect(projectQueries.deleteProject).not.toHaveBeenCalled();

		releaseCleanup();
		await vi.waitFor(() => expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-late-cancel'));
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull());
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('rolls back a setup cancelled right after its finalization claimed the lock', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-cancelled-at-claim');
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => {
			expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context');
			expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull();
		});
		const claimMock = vi.mocked(warehouseProvisioningJobQueries.claimWarehouseProvisioningJob);
		const claim = claimMock.getMockImplementation();
		claimMock.mockImplementationOnce(async (...args) => {
			const claimed = await claim?.(...args);
			await cancelWarehouseProvisioning('user-1');
			return claimed ?? null;
		});

		await expect(
			submitWarehouseBusinessContext('user-1', 'chat-1', {
				businessContext: { additionalContext: 'A bicycle rental company.' },
				modelProjectId: 'example-project',
			}),
		).rejects.toThrow();

		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-cancelled-at-claim');
		expect(warehouseJobs.get(jobId)).toMatchObject({ status: 'cancelled', lockedBy: null });
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('stops the running command of a cancelled setup without reporting a failure', async () => {
		mockSuccessfulProvisioning('project-running');
		let killSync: ReturnType<typeof vi.fn> | undefined;
		vi.mocked(spawn).mockImplementation((_command, args) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			queueMicrotask(async () => {
				if (args?.[0] === 'sync') {
					killSync = child.kill;
					await cancelWarehouseProvisioning('user-1');
					child.stdout.emit('data', Buffer.from('Syncing 10%\n'));
					return;
				}
				child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
				child.emit('close', 0);
			});
			return child as never;
		});

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);

		await vi.waitFor(() => expect(killSync).toHaveBeenCalledWith('SIGTERM'));
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull());
		expect(warehouseJobs.get(jobId)).toMatchObject({
			status: 'cancelled',
			failedStatus: 'syncing',
			error: 'The warehouse setup was cancelled because the onboarding was restarted.',
		});
		expect(createNewProject).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('stops the running command of a cancelled setup even when it prints nothing', async () => {
		vi.useFakeTimers();
		mockSuccessfulProvisioning('project-quiet');
		let killSync: ReturnType<typeof vi.fn> | undefined;
		vi.mocked(spawn).mockImplementation((_command, args) => {
			const child = Object.assign(new EventEmitter(), {
				stdout: new EventEmitter(),
				stderr: new EventEmitter(),
				kill: vi.fn(),
			});
			queueMicrotask(async () => {
				if (args?.[0] === 'sync') {
					killSync = child.kill;
					await cancelWarehouseProvisioning('user-1');
					return;
				}
				child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
				child.emit('close', 0);
			});
			return child as never;
		});

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('cancelled'));
		expect(killSync).not.toHaveBeenCalled();
		await vi.advanceTimersByTimeAsync(5_000);

		expect(killSync).toHaveBeenCalledWith('SIGTERM');
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.lockedBy).toBeNull());
		expect(createNewProject).not.toHaveBeenCalled();
		expect(logger.error).not.toHaveBeenCalled();
	});

	it('lets nao sync run past half an hour and finish, like the CLI', async () => {
		vi.useFakeTimers();
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-long-sync');
		const sync = mockRunningCommand('sync');

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(sync.finish).toBeDefined());
		await vi.advanceTimersByTimeAsync(31 * 60_000);

		expect(sync.kill).not.toHaveBeenCalled();
		sync.finish?.();
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context'));
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('still stops a nao debug that runs past its timeout', async () => {
		vi.useFakeTimers();
		mockSuccessfulProvisioning('project-stuck-debug');
		const debug = mockRunningCommand('debug');

		const { jobId } = await startOnboardingSetup();
		await vi.waitFor(() => expect(debug.finish).toBeDefined());
		await vi.advanceTimersByTimeAsync(5 * 60_000);

		expect(debug.kill).toHaveBeenCalledWith('SIGTERM');
		await vi.waitFor(() =>
			expect(warehouseJobs.get(jobId)).toMatchObject({
				status: 'failed',
				error: 'nao debug timed out. Check the logs for details.',
			}),
		);
		expect(createNewProject).not.toHaveBeenCalled();
	});

	it('masks secret credentials printed by a nao command before storing its logs', async () => {
		mockSuccessfulProvisioning('project-redacted');
		mockPreparedWarehousePassword('super-secret-value');
		mockSyncOutput(['nao sync on port 5432 with super-secret-value\n']);

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context'));

		expect(warehouseJobs.get(jobId)?.logs).toContain(
			'nao sync on port 5432 with [REDACTED:NAO_ONBOARDING_POSTGRES_PASSWORD]',
		);
	});

	it('masks a secret split across chunks before the logs are cut to their size limit', async () => {
		mockSuccessfulProvisioning('project-trimmed-logs');
		mockPreparedWarehousePassword('super-secret-value');
		mockSyncOutput(['nao sync with super-secret-', `value${'y'.repeat(7990)}`]);

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context'));

		const logs = warehouseJobs.get(jobId)?.logs ?? '';
		expect(logs).toMatch(/y$/);
		expect(logs).not.toContain('cret-value');
	});

	it('keeps secrets printed by a failed nao command out of the backend logs', async () => {
		mockSuccessfulProvisioning('project-failed-command');
		mockPreparedWarehousePassword('super-secret-value');
		mockSyncOutput(['connection refused with super-secret-value\n'], 1);

		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('failed'));

		expect(logger.error).toHaveBeenCalledWith(
			expect.stringContaining('connection refused with [REDACTED:NAO_ONBOARDING_POSTGRES_PASSWORD]'),
			expect.anything(),
		);
		expect(JSON.stringify(vi.mocked(logger.error).mock.calls)).not.toContain('super-secret-value');
		expect(JSON.stringify(warehouseJobs.get(jobId))).not.toContain('super-secret-value');
	});

	it('rolls back a cancelled setup whose worker stopped before cleaning up', async () => {
		const registeredProjectDirectory = mockSuccessfulProvisioning('project-abandoned');
		const { jobId } = await startOnboardingSetup();
		await submitContextSources(jobId);
		await vi.waitFor(() => expect(warehouseJobs.get(jobId)?.status).toBe('awaiting_context'));
		const job = warehouseJobs.get(jobId);
		if (!job) {
			throw new Error('Expected provisioning job');
		}
		warehouseJobs.set(jobId, { ...job, status: 'finalizing', lockedBy: 'dead-worker', lockedAt: new Date() });

		await expect(cancelWarehouseProvisioning('user-1')).resolves.toBe(true);
		expect(projectQueries.deleteProject).not.toHaveBeenCalled();

		const cancelledJob = warehouseJobs.get(jobId);
		if (!cancelledJob) {
			throw new Error('Expected cancelled job');
		}
		warehouseJobs.set(jobId, { ...cancelledJob, lockedAt: new Date(Date.now() - 10 * 60_000) });
		await reconcileWarehouseProvisioningJobs();

		expect(projectQueries.deleteProject).toHaveBeenCalledWith('project-abandoned');
		expect(warehouseJobs.get(jobId)).toMatchObject({ status: 'cancelled', lockedBy: null, lockedAt: null });
		fs.rmSync(registeredProjectDirectory, { recursive: true, force: true });
	});

	it('has nothing to cancel when no setup is in progress', async () => {
		await expect(cancelWarehouseProvisioning('user-1')).resolves.toBe(false);
	});

	it('shares a connection test that failed after the latest setup with the agent', async () => {
		vi.mocked(warehouseConnectionCheckQueries.getLatestWarehouseConnectionCheck).mockResolvedValueOnce({
			id: 'check-1',
			userId: 'user-1',
			provider: 'snowflake',
			outcome: 'connection_error',
			error: 'Could not connect. Check Account Identifier.',
			createdAt: new Date(),
		});

		await expect(getOnboardingWarehouseState('user-1', 'chat-1')).resolves.toEqual({
			setup: null,
			failedConnectionTest: { provider: 'snowflake', error: 'Could not connect. Check Account Identifier.' },
		});
	});

	it.each([
		{
			error: new Error('nao init failed: unexpected init output'),
			expected: 'nao init failed. Check the logs for details.',
		},
		{
			error: new Error('nao debug failed: password authentication failed for user "nao"'),
			expected: 'nao debug failed. Check the logs for details.',
		},
		{
			error: new Error('nao sync failed: unexpected sync output'),
			expected: 'nao sync failed. Check the logs for details.',
		},
		{
			error: new Error('nao debug timed out'),
			expected: 'nao debug timed out. Check the logs for details.',
		},
		{
			error: new Error('password authentication failed for user "nao"'),
			expected: 'The warehouse rejected these credentials. Check them and try again.',
		},
		{
			error: new Error('Missing package: ibis-framework[postgres] / nao-core[redshift]'),
			expected:
				'The redshift connector is not installed on this nao instance. Ask an administrator to install nao-core[redshift] and restart the service.',
		},
		{
			error: new Error('Unexpected provisioning failure'),
			expected: 'Warehouse setup failed. Check the connection details and try again.',
		},
	])('returns a safe public provisioning error', ({ error, expected }) => {
		expect(getPublicProvisioningError(error)).toBe(expected);
	});
});

function startOnboardingSetup() {
	return startWarehouseProvisioning({
		userId: 'user-1',
		orgId: 'org-1',
		projectName: 'analytics',
		onboardingChatId: 'chat-1',
		provider: 'postgres',
		credentials: { host: 'warehouse.example.com', password: 'secret' },
	});
}

function markJobFailed(jobId: string, changes: Partial<MockWarehouseJob> = {}): MockWarehouseJob {
	const job = warehouseJobs.get(jobId);
	if (!job) {
		throw new Error('Expected provisioning job');
	}
	const failedJob: MockWarehouseJob = {
		...job,
		status: 'failed',
		failedStatus: 'syncing',
		error: 'nao sync failed. Check the logs for details.',
		finishedAt: new Date(),
		...changes,
	};
	warehouseJobs.set(jobId, failedJob);
	return failedJob;
}

function mockSuccessfulProvisioning(projectId: string): string {
	const registeredProjectDirectory = fs.mkdtempSync(path.join(os.tmpdir(), 'registered-project-test-'));
	vi.mocked(projectQueries.getProjectByOrgAndName).mockResolvedValue(null);
	vi.mocked(createTempProjectDir).mockReturnValue(
		fs.mkdtempSync(path.join(os.tmpdir(), 'warehouse-onboarding-test-')),
	);
	vi.mocked(createNewProject).mockResolvedValue({
		projectId,
		projectName: 'analytics',
		status: 'created',
	});
	vi.mocked(projectQueries.getProjectById).mockResolvedValue({
		id: projectId,
		projectName: 'analytics',
		path: registeredProjectDirectory,
	} as never);
	vi.mocked(saveProjectWarehouseEnvVars).mockResolvedValue();
	vi.mocked(generateOnboardingRules).mockResolvedValue();
	vi.mocked(provisionManagedGithubRepository).mockResolvedValue({
		repoFullName: 'nao-org/nao-analytics-project',
		url: 'https://github.com/nao-org/nao-analytics-project',
		created: true,
	});
	vi.mocked(spawn).mockImplementation((_command, args, options) => {
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill: vi.fn(),
		});
		createSyncedTable(args, options?.cwd);
		queueMicrotask(() => {
			child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
			child.emit('close', 0);
		});
		return child as never;
	});
	vi.stubGlobal(
		'fetch',
		vi.fn().mockImplementation(
			async () =>
				new Response(
					JSON.stringify({
						database_config: { type: 'postgres' },
						env_vars: { POSTGRES_PASSWORD: 'secret' },
					}),
					{ status: 200, headers: { 'Content-Type': 'application/json' } },
				),
		),
	);
	return registeredProjectDirectory;
}

function createSyncedTable(args: readonly string[] | undefined, cwd: string | URL | undefined): void {
	if (args?.[0] !== 'sync' || !args.includes('databases') || !cwd) {
		return;
	}
	fs.mkdirSync(path.join(String(cwd), 'databases/type=postgres/database=analytics/schema=public/table=orders'), {
		recursive: true,
	});
}

function mockPreparedWarehousePassword(password: string): void {
	vi.mocked(fetch).mockImplementation(
		async () =>
			new Response(
				JSON.stringify({
					database_config: { type: 'postgres' },
					env_vars: {
						NAO_ONBOARDING_POSTGRES_PASSWORD: JSON.stringify(password),
						NAO_ONBOARDING_POSTGRES_PORT: '5432',
					},
				}),
				{ status: 200, headers: { 'Content-Type': 'application/json' } },
			),
	);
}

function mockRunningCommand(command: string): { kill?: ReturnType<typeof vi.fn>; finish?: () => void } {
	const running: { kill?: ReturnType<typeof vi.fn>; finish?: () => void } = {};
	vi.mocked(spawn).mockImplementation((_command, args, options) => {
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill: vi.fn(),
		});
		queueMicrotask(() => {
			if (args?.[0] === command) {
				running.kill = child.kill;
				running.finish = () => {
					createSyncedTable(args, options?.cwd);
					child.emit('close', 0);
				};
				return;
			}
			child.stdout.emit('data', Buffer.from(`Running nao ${args?.[0]}\n`));
			child.emit('close', 0);
		});
		return child as never;
	});
	return running;
}

function mockSyncOutput(chunks: string[], exitCode = 0): void {
	vi.mocked(spawn).mockImplementation((_command, args, options) => {
		const child = Object.assign(new EventEmitter(), {
			stdout: new EventEmitter(),
			stderr: new EventEmitter(),
			kill: vi.fn(),
		});
		const isSync = args?.[0] === 'sync';
		queueMicrotask(() => {
			for (const chunk of isSync ? chunks : [`Running nao ${args?.[0]}\n`]) {
				child.stdout.emit('data', Buffer.from(chunk));
			}
			createSyncedTable(args, options?.cwd);
			child.emit('close', isSync ? exitCode : 0);
		});
		return child as never;
	});
}
