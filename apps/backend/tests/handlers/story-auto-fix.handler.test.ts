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
vi.mock('../../src/services/agent', () => ({
	agentService: { assertRunAvailable: mocks.assertRunAvailable, create: mocks.createAgent },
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

import { storyAutoFixHandler } from '../../src/handlers/story-auto-fix.handler';

const STORY = {
	id: 'story-1',
	chatId: 'chat-1',
	title: 'Revenue',
	isLive: true,
	archivedAt: null,
	autoFixRefreshFailures: true,
	projectId: 'project-1',
	userId: 'owner-1',
};
const ERROR = 'column "revenue" does not exist';

describe('automatic story fix', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStoryById.mockResolvedValue(STORY);
		mocks.getChat.mockResolvedValue([{ id: 'chat-1', messages: [] }]);
		mocks.assertRunAvailable.mockResolvedValue({ provider: 'openai', modelId: 'gpt' });
		mocks.createAgent.mockResolvedValue({ streamToCompletion: mocks.streamToCompletion });
		mocks.streamToCompletion.mockResolvedValue({ text: 'Renamed revenue to total_revenue.' });
		mocks.refreshStoryManually.mockResolvedValue(undefined);
	});

	it.each([
		['fixed', 2, null],
		['still_failing', 2, new Error('still broken')],
		['not_fixed', 1, null],
	])('reports %s to the owner', async (outcome, versionAfter, refreshError) => {
		mocks.getLatestVersionByStoryId
			.mockResolvedValueOnce({ version: 1 })
			.mockResolvedValueOnce({ version: versionAfter });
		if (refreshError) {
			mocks.refreshStoryManually.mockRejectedValue(refreshError);
		}

		await storyAutoFixHandler({ storyId: 'story-1', errorMessage: ERROR });

		expect(mocks.upsertMessage).toHaveBeenCalledWith(
			expect.objectContaining({
				chatId: 'chat-1',
				source: 'storyAutoFix',
				parts: [{ type: 'text', text: expect.stringContaining(ERROR) }],
			}),
		);
		expect(mocks.refreshStoryManually).toHaveBeenCalledTimes(versionAfter > 1 ? 1 : 0);
		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith({
			projectId: 'project-1',
			ownerId: 'owner-1',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			errorMessage: ERROR,
			outcome,
			summary: 'Renamed revenue to total_revenue.',
		});
	});

	it('emails the owner without retrying when the agent cannot run', async () => {
		mocks.getLatestVersionByStoryId.mockResolvedValue({ version: 1 });
		mocks.assertRunAvailable.mockRejectedValue(new Error('Monthly budget reached'));

		await expect(storyAutoFixHandler({ storyId: 'story-1', errorMessage: ERROR })).resolves.toBeUndefined();

		expect(mocks.notifyStoryAutoFix).toHaveBeenCalledWith(
			expect.objectContaining({
				outcome: 'not_fixed',
				summary: expect.stringContaining('Monthly budget reached'),
			}),
		);
	});
});
