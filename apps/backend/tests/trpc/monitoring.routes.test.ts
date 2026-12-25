import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryById: vi.fn(),
	getStoryProjectId: vi.fn(),
	getStoryMonitoring: vi.fn(),
	updateStoryLiveSettings: vi.fn(),
	applyStoryAdminAction: vi.fn(),
	roles: {} as Record<string, 'admin' | 'user' | null>,
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', name: 'Project', orgId: 'org-id' })),
	getUserRoleInProject: vi.fn(async (_projectId: string, userId: string) => mocks.roles[userId] ?? null),
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getStoryProjectId: mocks.getStoryProjectId,
	getStoryOwnerId: vi.fn(async () => 'owner-id'),
}));
vi.mock('../../src/queries/shared-story.queries', () => ({ getStoryShareRole: vi.fn() }));
vi.mock('../../src/services/story-refresh.service', () => ({ updateStoryLiveSettings: mocks.updateStoryLiveSettings }));
vi.mock('../../src/services/story-monitoring.service', () => ({
	applyStoryAdminAction: mocks.applyStoryAdminAction,
	getStoryMonitoring: mocks.getStoryMonitoring,
}));
vi.mock('../../src/services/monitoring-automations.service', () => ({}));
vi.mock('../../src/trpc/automation.routes', async () => ({
	automationAdminProcedure: (await import('../../src/trpc/trpc')).adminProtectedProcedure,
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
}));

import { monitoringRoutes } from '../../src/trpc/monitoring.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const testRouter = router({ monitoring: monitoringRoutes });
const createCaller = (userId: string) => createTestCaller(testRouter, { userId });

const stopSchedule = { isLive: false, isLiveTextDynamic: false, cacheSchedule: null, cacheScheduleDescription: null };

describe('monitoring story live settings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.roles = { 'admin-id': 'admin', 'owner-id': 'user' };
		mocks.getStoryProjectId.mockResolvedValue('project-id');
		mocks.getStoryById.mockResolvedValue({
			id: 'story-id',
			isLive: true,
			isLiveTextDynamic: true,
			cacheSchedule: '0 * * * *',
			cacheScheduleDescription: null,
			code: 'private story code',
		});
	});

	it('lets an admin read and stop the schedule of a story they do not own', async () => {
		const caller = createCaller('admin-id').monitoring;

		await expect(caller.getStoryLiveSettings({ storyId: 'story-id' })).resolves.toEqual({
			isLive: true,
			isLiveTextDynamic: true,
			cacheSchedule: '0 * * * *',
			cacheScheduleDescription: null,
		});
		await caller.updateStoryLiveSettings({ storyId: 'story-id', ...stopSchedule });

		expect(mocks.updateStoryLiveSettings).toHaveBeenCalledWith('story-id', stopSchedule);
	});

	it('lets only an admin change several stories at once, within their project', async () => {
		const input = { storyIds: ['story-id', 'other-story-id'], action: { type: 'archive' as const } };

		await createCaller('admin-id').monitoring.updateStories(input);
		await expect(createCaller('owner-id').monitoring.updateStories(input)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});

		expect(mocks.applyStoryAdminAction.mock.calls).toEqual([
			[
				'project-id',
				input.storyIds,
				input.action,
				{ id: 'admin-id', role: 'admin', projectId: 'project-id', canEnablePublicLinks: true },
			],
		]);
	});

	it.each([
		{ caseName: 'a member who is not admin', userId: 'owner-id', storyProjectId: 'project-id', code: 'FORBIDDEN' },
		{ caseName: 'a story of another project', userId: 'admin-id', storyProjectId: 'other-id', code: 'NOT_FOUND' },
	])('refuses $caseName', async ({ userId, storyProjectId, code }) => {
		mocks.getStoryProjectId.mockResolvedValue(storyProjectId);

		await expect(
			createCaller(userId).monitoring.updateStoryLiveSettings({ storyId: 'story-id', ...stopSchedule }),
		).rejects.toMatchObject({ code });
		expect(mocks.updateStoryLiveSettings).not.toHaveBeenCalled();
	});
});

describe('monitoring of a story opened from a conversation', () => {
	const caller = testRouter.createCaller({
		session: null,
		mcpAppSession: { user: { id: 'owner-id' }, projectId: 'project-id', twoFactorSetupRequired: false },
		selectedProjectId: 'project-id',
	} as never).monitoring;

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.roles = { 'owner-id': 'user' };
		mocks.getStoryMonitoring.mockResolvedValue({ storyId: 'story-id' });
	});

	it('shows the monitoring of a story of the project the conversation was opened for', async () => {
		mocks.getStoryProjectId.mockResolvedValue('project-id');

		await expect(caller.getStory({ storyId: 'story-id' })).resolves.toEqual({ storyId: 'story-id' });
	});

	it('answers not found for a story the user owns in another project', async () => {
		mocks.getStoryProjectId.mockResolvedValue('other-id');

		await expect(caller.getStory({ storyId: 'story-id' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(mocks.getStoryMonitoring).not.toHaveBeenCalled();
	});
});
