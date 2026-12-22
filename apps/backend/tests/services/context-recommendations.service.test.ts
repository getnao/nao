import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/db/db';
import { project, user } from '../../src/db/sqlite-schema';
import { cancelRun, getLatestRun } from '../../src/queries/context-recommendation.queries';
import { startContextRecommendations } from '../../src/services/context-recommendations.service';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const mocks = vi.hoisted(() => ({
	createAgent: vi.fn(),
	disposeAgent: vi.fn(),
	ensureFeedbackCoverage: vi.fn(),
	resolveRecommendationRepo: vi.fn(),
	stream: vi.fn(),
	triggerAutomations: vi.fn(),
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../src/services/agent', () => ({
	agentService: { create: mocks.createAgent, dispose: mocks.disposeAgent },
}));
vi.mock('../../src/services/context-pr.service', () => ({
	resolveRecommendationRepo: mocks.resolveRecommendationRepo,
	autoCreateRecommendationPullRequests: vi.fn(),
}));
vi.mock('../../src/services/context-recommendations.feedback-coverage', () => ({
	ensureFeedbackCoverage: mocks.ensureFeedbackCoverage,
	normalizeFeedbackLinks: vi.fn(),
}));
vi.mock('../../src/services/automation-event-triggers.service', () => ({
	triggerRecommendationRunAutomations: mocks.triggerAutomations,
}));
vi.mock('../../src/services/user-group-llm-access.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/user-group-llm-access.service')>()),
	resolveUserBackgroundModelSelection: async () => ({ provider: 'openai', modelId: 'gpt-4o' }),
}));

const PROJECT_ID = 'context-recommendation-run-project';
const USER_ID = 'context-recommendation-run-user';

describe('context recommendation run cancellation', () => {
	const temporaryFolder = useTemporaryFolders();

	beforeEach(async () => {
		vi.resetAllMocks();
		mocks.resolveRecommendationRepo.mockResolvedValue(null);
		mocks.createAgent.mockResolvedValue({ stream: mocks.stream });
		mocks.stream.mockImplementation(() => new ReadableStream({ start: (controller) => controller.close() }));
		await db.insert(project).values({
			id: PROJECT_ID,
			name: 'Recommendations',
			type: 'local',
			path: temporaryFolder('context-recommendation-run-'),
		});
		await db.insert(user).values({ id: USER_ID, name: 'Test User', email: 'recommendation-run@example.com' });
	});

	afterEach(async () => {
		await db.delete(project).where(eq(project.id, PROJECT_ID));
		await db.delete(user).where(eq(user.id, USER_ID));
	});

	afterAll(() => {
		db.$client.close();
	});

	it.each(['setup', 'agent creation', 'analysis'] as const)(
		'does not publish after cancellation during %s',
		async (phase) => {
			const reached = Promise.withResolvers<void>();
			const resume = Promise.withResolvers<void>();
			if (phase === 'setup') {
				mocks.resolveRecommendationRepo.mockImplementationOnce(async () => {
					reached.resolve();
					await resume.promise;
					return null;
				});
			} else if (phase === 'agent creation') {
				mocks.createAgent.mockImplementationOnce(async () => {
					reached.resolve();
					await resume.promise;
					return { stream: mocks.stream };
				});
			} else {
				mocks.stream.mockImplementationOnce(
					() =>
						new ReadableStream({
							async start(controller) {
								reached.resolve();
								await resume.promise;
								controller.close();
							},
						}),
				);
			}

			const execution = await startRun();
			await reached.promise;
			try {
				await expect(cancelRun(PROJECT_ID, execution.runId)).resolves.toMatchObject({ status: 'cancelled' });
			} finally {
				resume.resolve();
				await execution.completion;
			}

			if (phase !== 'analysis') {
				expect(mocks.stream).not.toHaveBeenCalled();
			}
			if (phase === 'agent creation') {
				expect(mocks.disposeAgent).toHaveBeenCalledOnce();
			}
			expect(mocks.ensureFeedbackCoverage).not.toHaveBeenCalled();
			expect(mocks.triggerAutomations).not.toHaveBeenCalled();
		},
	);

	it.each(['completed', 'failed'] as const)('preserves a %s publication over queued cancellation', async (status) => {
		const publishing = Promise.withResolvers<void>();
		const resume = Promise.withResolvers<void>();
		const failure = new Error('Publication failed');
		mocks.ensureFeedbackCoverage.mockImplementationOnce(async () => {
			publishing.resolve();
			await resume.promise;
			if (status === 'failed') {
				throw failure;
			}
		});
		const execution = await startRun();
		await publishing.promise;
		const cancellation = cancelRun(PROJECT_ID, execution.runId);
		const result =
			status === 'failed'
				? expect(execution.completion).rejects.toBe(failure)
				: expect(execution.completion).resolves.toBeUndefined();

		resume.resolve();
		await result;
		await expect(cancellation).resolves.toBeNull();
		await expect(getLatestRun(PROJECT_ID)).resolves.toMatchObject({
			status,
			errorMessage: status === 'failed' ? failure.message : null,
		});
		expect(mocks.triggerAutomations).toHaveBeenCalledOnce();
	});
});

async function startRun() {
	const execute = await startContextRecommendations(PROJECT_ID, { trigger: 'manual', triggeredByUserId: USER_ID });
	const run = await getLatestRun(PROJECT_ID);
	if (!execute || !run) {
		throw new Error('Expected a running recommendation run');
	}
	return { runId: run.id, completion: execute() };
}
