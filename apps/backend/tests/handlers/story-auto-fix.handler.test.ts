import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getLatestVersionByStoryId: vi.fn(),
	upsertMessage: vi.fn(),
	getChat: vi.fn(),
	assertRunAvailable: vi.fn(),
	createAgent: vi.fn(),
	streamToCompletion: vi.fn(),
	refreshStoryManually: vi.fn(),
	notifyStoryAutoFix: vi.fn(),
	updateJobPayload: vi.fn(),
	getRunningAgent: vi.fn(),
	isRunningElsewhere: vi.fn(),
}));

vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getLatestVersionByStoryId: mocks.getLatestVersionByStoryId,
	getStoryProjectId: vi.fn(),
	getStoryOwnerId: vi.fn(),
}));
vi.mock('../../src/queries/chat.queries', () => ({
	upsertMessage: mocks.upsertMessage,
	getChat: mocks.getChat,
}));
vi.mock('../../src/queries/scheduled-job.queries', () => ({
	updateJobPayload: mocks.updateJobPayload,
}));
vi.mock('../../src/services/agent', () => ({
	agentService: {
		assertRunAvailable: mocks.assertRunAvailable,
		create: mocks.createAgent,
		get: mocks.getRunningAgent,
	},
}));
vi.mock('../../src/services/agent-stream', () => ({
	agentStreamService: { isRunningElsewhere: mocks.isRunningElsewhere },
}));
vi.mock('../../src/utils/logger', () => ({
	describeError: (error: Error) => error.message,
	logger: { warn: vi.fn() },
}));
vi.mock('../../src/services/editable-story', () => ({
	ensureStoryChat: async () => 'chat-1',
}));
vi.mock('../../src/services/mcp', () => ({ mcpService: { initializeMcpState: vi.fn() } }));
vi.mock('../../src/services/skill', () => ({ skillService: { initializeSkills: vi.fn() } }));
vi.mock('../../src/services/story-refresh.service', () => ({
	refreshStoryManually: mocks.refreshStoryManually,
}));
vi.mock('../../src/services/notification.service', () => ({
	notifyStoryAutoFix: mocks.notifyStoryAutoFix,
}));

import type { DBScheduledJob } from '../../src/db/abstractSchema';
import { storyAutoFixHandler } from '../../src/handlers/story-auto-fix.handler';
import { DeferJobError } from '../../src/services/scheduler.service';

const STORY = {
	id: 'story-1',
	chatId: 'chat-1',
	title: 'Revenue',
	isLive: true,
	archivedAt: null,
	autoFixRefreshFailures: true,
	autoFixAttemptedAt: new Date('2026-12-01T00:00:00Z'),
	projectId: 'project-1',
	userId: 'owner-1',
};
const ERROR = 'column "revenue" does not exist';
const ATTEMPTED_AT = STORY.autoFixAttemptedAt.getTime();

describe('automatic story fix', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStoryById.mockResolvedValue(STORY);
		mocks.getChat.mockResolvedValue([{ id: 'chat-1', messages: [] }]);
		mocks.assertRunAvailable.mockResolvedValue({ provider: 'openai', modelId: 'gpt' });
		mocks.createAgent.mockResolvedValue({ streamToCompletion: mocks.streamToCompletion });
		mocks.streamToCompletion.mockResolvedValue({ text: 'Renamed revenue to total_revenue.' });
		mocks.refreshStoryManually.mockResolvedValue(undefined);
		mocks.getRunningAgent.mockReturnValue(undefined);
		mocks.isRunningElsewhere.mockResolvedValue(false);
	});

	it.each([
		['fixed', 2, null, 'manual'],
		['still_failing', 2, new Error('still broken'), 'schedule'],
		['not_fixed', 1, null, undefined],
	] as const)('reports %s to the owner', async (outcome, versionAfter, refreshError, trigger) => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.streamToCompletion.mockImplementation(async () => {
			mocks.getLatestVersionByStoryId.mockResolvedValue({ version: versionAfter });
			return { text: 'Renamed revenue to total_revenue.' };
		});
		if (refreshError) {
			mocks.refreshStoryManually.mockRejectedValue(refreshError);
		}

		await storyAutoFixHandler({ storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT, trigger });

		expect(mocks.upsertMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: 'chat-1',
				source: 'storyAutoFix',
				parts: [
					{
						type: 'text',
						text: expect.stringContaining(
							`The ${trigger === 'manual' ? 'manual' : 'scheduled'} refresh of the live story "Revenue" (id "story-1") failed with this error:\n${ERROR}`,
						),
					},
				],
			}),
		);
		expect(mocks.refreshStoryManually).toHaveBeenCalledTimes(versionAfter > 1 ? 1 : 0);
		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith({
			projectId: 'project-1',
			ownerId: 'owner-1',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			errorMessage: ERROR,
			trigger: trigger ?? 'schedule',
			outcome,
			summary: 'Renamed revenue to total_revenue.',
		});
	});

	it('emails the owner without retrying when the agent cannot run', async () => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.assertRunAvailable.mockRejectedValue(new Error('Monthly budget reached'));

		await expect(
			storyAutoFixHandler({ storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT }),
		).resolves.toBeUndefined();

		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: 'not_fixed',
				summary: expect.stringContaining('Monthly budget reached'),
			}),
		);
	});

	it('reports what the agent changed, without running it again, when the job is reclaimed after a restart', async () => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		const payload = { storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT };
		const job = { id: 'job-1', attempts: 1, maxAttempts: 1, payload } as DBScheduledJob;

		await storyAutoFixHandler(payload, job);
		const [, savedPayload] = mocks.updateJobPayload.mock.calls[0];
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 2 });
		mocks.notifyStoryAutoFix.mockClear();
		await storyAutoFixHandler(savedPayload, { ...job, attempts: 2, payload: savedPayload });

		expect(mocks.createAgent).toHaveBeenCalledTimes(1);
		expect(mocks.upsertMessage).toHaveBeenCalledTimes(1);
		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'fixed', summary: expect.stringContaining('interrupted') }),
		);
	});

	it.each([
		['a successful refresh ended its failure streak', null],
		['a later failure streak queued its own fix', new Date('2026-12-02T00:00:00Z')],
	])('does nothing once %s while the fix was queued', async (_case, autoFixAttemptedAt) => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.getStoryById.mockResolvedValue({ ...STORY, autoFixAttemptedAt });

		await storyAutoFixHandler(
			{ storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT },
			jobCreatedAgo(0),
		);

		expect(mocks.createAgent).not.toHaveBeenCalled();
		expect(mocks.notifyStoryAutoFix).not.toHaveBeenCalled();
	});

	it('defers the fix, before checking the budget, while the story chat answers the owner', async () => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.getRunningAgent.mockReturnValue({});

		await expect(
			storyAutoFixHandler(
				{ storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT },
				jobCreatedAgo(0),
			),
		).rejects.toThrow(DeferJobError);

		expect(mocks.assertRunAvailable).not.toHaveBeenCalled();
		expect(mocks.createAgent).not.toHaveBeenCalled();
		expect(mocks.notifyStoryAutoFix).not.toHaveBeenCalled();
	});

	it('tells the owner when the story chat stays busy on another server for 30 minutes', async () => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.isRunningElsewhere.mockResolvedValue(true);

		await storyAutoFixHandler(
			{ storyId: 'story-1', errorMessage: ERROR, attemptedAt: ATTEMPTED_AT },
			jobCreatedAgo(31 * 60_000),
		);

		expect(mocks.createAgent).not.toHaveBeenCalled();
		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith(
			expect.objectContaining({ outcome: 'not_fixed', summary: expect.stringContaining('stayed busy') }),
		);
	});
});

function jobCreatedAgo(ms: number): DBScheduledJob {
	return { id: 'job-1', attempts: 1, maxAttempts: 1, createdAt: new Date(Date.now() - ms) } as DBScheduledJob;
}
