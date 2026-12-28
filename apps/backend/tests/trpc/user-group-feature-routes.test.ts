import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	automationsEnabled: true,
	archiveStory: vi.fn(),
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
	buildDownloadResponse: vi.fn(),
	deleteAutomation: vi.fn(),
	createSharedStory: vi.fn(),
	pinSharedStory: vi.fn(),
	createStoryVersion: vi.fn(),
	createStandaloneVersion: vi.fn(),
	getDisplaySettings: vi.fn(),
	getAutomation: vi.fn(),
	getChatInfo: vi.fn(),
	getChatOwnerId: vi.fn(),
	getChatProjectId: vi.fn(),
	getLatestStoryRefreshFailure: vi.fn(),
	getLatestVersionByChatAndSlug: vi.fn(),
	listStoryVersions: vi.fn(),
	getQueryDataFromCode: vi.fn(),
	getStoryQueryData: vi.fn(),
	getStoryByChatAndSlug: vi.fn(),
	getStorySharingInfo: vi.fn(),
	getStoryOwnerId: vi.fn(),
	getStoryProjectId: vi.fn(),
	getStoryShareRole: vi.fn(),
	getVersionByNumber: vi.fn(),
	hasLicenseFeature: vi.fn(),
	listAutomationFeedRuns: vi.fn(),
	listAutomationRuns: vi.fn(),
	listAutomations: vi.fn(),
	listUserChatStories: vi.fn(),
	logActivity: vi.fn(),
	moveStoryToFolder: vi.fn(),
	renameStory: vi.fn(),
	resolveUserGroupAccess: vi.fn(),
	saveStoryInPrivateRoot: vi.fn(),
	updateAutomation: vi.fn(),
	role: 'user' as 'admin' | 'user' | 'viewer' | null,
}));

vi.mock('../../src/env', () => ({
	env: {
		get AUTOMATIONS_ENABLED() {
			return mocks.automationsEnabled;
		},
	},
}));
vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/handlers/automation.handler', () => ({
	AUTOMATION_JOB_NAME: 'automation',
	startAutomationRun: vi.fn(),
}));
vi.mock('../../src/handlers/story-refresh.handler', () => ({ STORY_REFRESH_JOB_NAME: 'story-refresh' }));
vi.mock('../../src/queries/activity.queries', () => ({
	getLatestStoryRefreshFailure: mocks.getLatestStoryRefreshFailure,
}));
vi.mock('../../src/queries/automation.queries', () => ({
	deleteAutomation: mocks.deleteAutomation,
	getAutomation: mocks.getAutomation,
	listAutomationFeedRuns: mocks.listAutomationFeedRuns,
	listAutomationRuns: mocks.listAutomationRuns,
	listAutomations: mocks.listAutomations,
	updateAutomation: mocks.updateAutomation,
}));
vi.mock('../../src/queries/chat.queries', () => ({
	getChatInfo: mocks.getChatInfo,
	getChatOwnerId: mocks.getChatOwnerId,
	getChatProjectId: mocks.getChatProjectId,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getDisplaySettings: mocks.getDisplaySettings,
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', name: 'Project', orgId: 'org-id' })),
	getUserRoleInProject: vi.fn(async () => mocks.role),
}));
vi.mock('../../src/queries/shared-story.queries', () => ({
	createSharedStory: mocks.createSharedStory,
	getQueryDataFromCode: mocks.getQueryDataFromCode,
	getSharedStory: vi.fn(),
	getSharedStoryByStoryId: vi.fn(),
	getSharedStoryRecipientUserIds: vi.fn(async () => []),
	getStoryShareAccess: vi.fn(async () => null),
	getSharedStoryInfo: vi.fn(async () => null),
	getStoryShareRole: mocks.getStoryShareRole,
	replaceSharedStoryAccess: vi.fn(async () => true),
	replaceSharedStoryGuests: vi.fn(async () => []),
	getSharedStoryAllowedUserIds: vi.fn(async () => []),
	getSharedStoryAllowedGroupIds: vi.fn(async () => []),
	pinSharedStory: mocks.pinSharedStory,
}));
vi.mock('../../src/services/project-sharing.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/project-sharing.service')>()),
	assertCanShareWith: vi.fn(),
	assertCanShareToProject: vi.fn(),
}));
vi.mock('../../src/services/user-group-availability.service', () => ({
	resolveAvailableUserGroupAccess: mocks.resolveUserGroupAccess,
}));
vi.mock('../../src/queries/story.queries', async (importOriginal) => ({
	StoryVersionConflictError: (await importOriginal<typeof import('../../src/queries/story.queries')>())
		.StoryVersionConflictError,
	createStoryVersion: mocks.createStoryVersion,
	createStandaloneVersion: mocks.createStandaloneVersion,
	archiveStory: mocks.archiveStory,
	getStoryByChatAndSlug: mocks.getStoryByChatAndSlug,
	getStoryById: mocks.getStoryByChatAndSlug,
	getLatestVersionByChatAndSlug: mocks.getLatestVersionByChatAndSlug,
	listStoryVersions: mocks.listStoryVersions,
	getStoryOwnerId: mocks.getStoryOwnerId,
	getStoryProjectId: mocks.getStoryProjectId,
	canUserAccessStory: vi.fn(async () => true),
	getStorySharingInfo: mocks.getStorySharingInfo,
	getStoryQueryDataByStoryIds: vi.fn(async () => new Map()),
	getVersionByNumber: mocks.getVersionByNumber,
	listUserChatStories: mocks.listUserChatStories,
	renameStory: mocks.renameStory,
}));
vi.mock('../../src/services/story-version-history', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-version-history')>()),
	withCreationSources: async <T>(stories: T[]) => stories,
}));
vi.mock('../../src/queries/story-folder.queries', () => ({
	keepDeliveryRecipientsWithinShare: vi.fn(),
	ensurePrivateRoot: vi.fn(async () => 'private-root'),
	ensureStoryPrivate: vi.fn(),
	getStoryFolderItem: vi.fn(async () => null),
	resolveFolderAudience: vi.fn(async () => ({ kind: 'project' })),
	setStoryFolder: vi.fn(),
	withProjectFolderLock: (_projectId: string, work: () => Promise<unknown>) => work(),
	moveStoryToFolder: mocks.moveStoryToFolder,
	saveStoryInPrivateRoot: mocks.saveStoryInPrivateRoot,
}));
vi.mock('../../src/services/activity', () => ({ logActivity: mocks.logActivity }));
vi.mock('../../src/services/story-edit-lock.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/story-edit-lock.service')>()),
	assertStoryEditable: vi.fn(async () => undefined),
	acquireStoryEditLock: vi.fn(async () => undefined),
	getStoryEditLockState: vi.fn(async () => null),
	releaseStoryEditLock: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/agent', () => ({ agentService: { get: vi.fn() } }));
vi.mock('../../src/agents/profiles/messaging', () => ({ messagingAgent: vi.fn() }));
vi.mock('../../src/agents/profiles/story-model', () => ({ storyModelAgent: vi.fn() }));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: mocks.assertOrganizationCloudBillingAccess,
	assertProjectCloudBillingAccess: mocks.assertProjectCloudBillingAccess,
}));
vi.mock('../../src/services/live-story', () => ({
	executeLiveQuery: vi.fn(),
	getStoryQueryData: mocks.getStoryQueryData,
	refreshStoryData: vi.fn(),
}));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(async () => false),
}));
vi.mock('../../src/services/story-delivery.service', () => ({
	assertValidDeliverySchedule: vi.fn(),
	disableStoryDelivery: vi.fn(),
	syncStoryDeliveryJob: vi.fn(),
}));
vi.mock('../../src/utils/analytics-event', () => ({ logAnalyticsEvent: vi.fn() }));
vi.mock('../../src/utils/story-download', () => ({ buildDownloadResponse: mocks.buildDownloadResponse }));

import { StoryVersionConflictError } from '../../src/queries/story.queries';
import {
	acquireStoryEditLock,
	assertStoryEditable,
	StoryEditLockedError,
} from '../../src/services/story-edit-lock.service';
import { automationRoutes } from '../../src/trpc/automation.routes';
import { sharedStoryRoutes } from '../../src/trpc/shared-story.routes';
import { storyRoutes } from '../../src/trpc/story.routes';
import { router } from '../../src/trpc/trpc';
import { HandlerError } from '../../src/utils/error';

const testRouter = router({
	automation: automationRoutes,
	storyShare: sharedStoryRoutes,
	story: storyRoutes,
});
const caller = createTestCaller(testRouter);
const NEW_AUTOMATION = { prompt: 'Summarize daily activity', webhookEnabled: true };
const EXISTING_STORY = { chatId: 'chat-id', storySlug: 'existing-story' };

describe('user group feature route enforcement', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.automationsEnabled = true;
		mocks.role = 'user';
		mocks.getChatOwnerId.mockResolvedValue('user-id');
		mocks.listStoryVersions.mockResolvedValue([]);
		mocks.getChatProjectId.mockResolvedValue('project-id');
		mocks.getChatInfo.mockResolvedValue({ id: 'chat-id', projectId: 'project-id' });
		mocks.getAutomation.mockResolvedValue(null);
		mocks.listAutomationFeedRuns.mockResolvedValue([]);
		mocks.listAutomationRuns.mockResolvedValue([]);
		mocks.listAutomations.mockResolvedValue([]);
		mocks.updateAutomation.mockResolvedValue(null);
		mocks.getStoryByChatAndSlug.mockResolvedValue({ id: 'story-id' });
		mocks.getStoryOwnerId.mockResolvedValue('user-id');
		mocks.getStoryProjectId.mockResolvedValue('project-id');
		mocks.createStoryVersion.mockResolvedValue({ storyId: 'story-id', version: 2 });
		mocks.getLatestVersionByChatAndSlug.mockResolvedValue({
			storyId: 'story-id',
			title: 'Existing Story',
			code: '# Existing',
			version: 2,
			isLive: false,
			cacheSchedule: null,
		});
		mocks.getQueryDataFromCode.mockResolvedValue(null);
		mocks.getStoryQueryData.mockResolvedValue({ queryData: null, cachedAt: null });
		mocks.getLatestStoryRefreshFailure.mockResolvedValue(null);
		mocks.getStorySharingInfo.mockResolvedValue(new Map());
		mocks.listUserChatStories.mockResolvedValue([
			{ id: 'story-id', projectId: 'project-id', slug: 'existing-story', code: '# Existing' },
		]);
		mocks.getDisplaySettings.mockResolvedValue({ dateFormat: 'MM/dd/yyyy' });
		mocks.buildDownloadResponse.mockReturnValue({ body: 'download' });
		mocks.createSharedStory.mockResolvedValue({ id: 'shared-story-id' });
		mockEffectiveFeatures(['storyCreation', 'automationCreation']);
	});

	it('denies Automation creation after the beta and role checks', async () => {
		mockEffectiveFeatures(['storyCreation']);

		await expect(caller.automation.create(NEW_AUTOMATION)).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Automation creation is not enabled for your user group.',
		});
		expect(mocks.resolveUserGroupAccess).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('allows existing Automation operations without the creation grant', async () => {
		mockEffectiveFeatures(['storyCreation']);
		mocks.getAutomation
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: 'automation-id', accessRole: 'owner' })
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce(null)
			.mockResolvedValueOnce({ id: 'automation-id', scheduledJobId: null });

		await expect(caller.automation.list()).resolves.toEqual([]);
		await expect(caller.automation.get({ id: 'automation-id' })).resolves.toBeNull();
		await expect(
			caller.automation.update({
				id: 'automation-id',
				title: 'Existing Automation',
				prompt: 'Updated prompt',
				webhookEnabled: true,
			}),
		).resolves.toBeNull();
		await expect(caller.automation.setEnabled({ id: 'automation-id', enabled: false })).resolves.toBeNull();
		await expect(caller.automation.runNow({ id: 'automation-id' })).resolves.toBeNull();
		await expect(caller.automation.delete({ id: 'automation-id' })).resolves.toEqual({ success: true });
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
		expect(mocks.listAutomations).toHaveBeenCalledWith('project-id', 'user-id');
		expect(mocks.getAutomation).toHaveBeenCalledWith('project-id', 'user-id', 'automation-id', 'viewer');
		expect(mocks.getAutomation).toHaveBeenCalledWith('project-id', 'user-id', 'automation-id', 'editor');
		expect(mocks.updateAutomation).toHaveBeenCalledWith(
			'project-id',
			'automation-id',
			expect.objectContaining({ title: 'Existing Automation', prompt: 'Updated prompt' }),
		);
		expect(mocks.deleteAutomation).toHaveBeenCalledWith('project-id', 'user-id', 'automation-id');
	});

	it('requires billing access to enable an Automation but allows disabling', async () => {
		mocks.assertProjectCloudBillingAccess.mockRejectedValueOnce(
			new HandlerError('FORBIDDEN', 'Cloud billing access is restricted'),
		);

		await expect(caller.automation.setEnabled({ id: 'automation-id', enabled: false })).resolves.toBeNull();
		await expect(
			caller.automation.update({
				id: 'automation-id',
				title: 'Paused',
				prompt: 'Prompt',
				webhookEnabled: true,
				enabled: false,
			}),
		).resolves.toBeNull();
		expect(mocks.assertProjectCloudBillingAccess).not.toHaveBeenCalled();

		await expect(caller.automation.setEnabled({ id: 'automation-id', enabled: true })).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Cloud billing access is restricted',
		});
		expect(mocks.assertProjectCloudBillingAccess).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('preserves the Automation beta check before the creation grant', async () => {
		mocks.automationsEnabled = false;

		await expect(caller.automation.create(NEW_AUTOMATION)).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Automations are disabled on this instance.',
		});
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('preserves the Automation role check before the creation grant', async () => {
		mocks.role = 'viewer';

		await expect(caller.automation.create(NEW_AUTOMATION)).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Viewers cannot perform this action',
		});
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('preserves Story ownership before feature grants', async () => {
		mocks.getStoryOwnerId.mockResolvedValue('another-user');

		await expect(caller.story.getStandalone({ storyId: 'story-id' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'You are not authorized to modify this story.',
		});
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('allows management of an owned Story without the creation grant', async () => {
		mockEffectiveFeatures(['automationCreation']);

		await expect(caller.story.rename({ storyId: 'story-id', title: 'Renamed' })).resolves.toBeUndefined();
		expect(mocks.renameStory).toHaveBeenCalledWith('story-id', 'Renamed');
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('allows listing, viewing, archiving, downloading, and sharing existing Stories without the creation grant', async () => {
		mockEffectiveFeatures([]);

		await expect(caller.story.listAll()).resolves.toHaveLength(1);
		await expect(caller.story.getLatest(EXISTING_STORY)).resolves.toMatchObject({ storyId: 'story-id' });
		await expect(caller.story.archive(EXISTING_STORY)).resolves.toBeUndefined();
		await expect(
			caller.story.download({
				...EXISTING_STORY,
				format: 'html',
			}),
		).resolves.toEqual({ body: 'download' });
		await expect(
			caller.storyShare.saveShareSettings({
				storyId: 'story-id',
				visibility: 'specific',
				users: [{ id: 'teammate', role: 'editor' }],
			}),
		).resolves.toBeUndefined();
		expect(mocks.createSharedStory).toHaveBeenCalledWith(
			expect.objectContaining({ storyId: 'story-id', visibility: 'specific' }),
		);
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
	});

	it('opens a story nobody can see yet to the whole project when an admin pins it', async () => {
		mockEffectiveFeatures([]);
		const pin = () => caller.storyShare.togglePin({ storyId: 'story-id' });

		await expect(pin()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.pinSharedStory).not.toHaveBeenCalled();

		mocks.role = 'admin';
		await expect(pin()).resolves.toBeUndefined();
		expect(mocks.createSharedStory).toHaveBeenCalledWith(expect.objectContaining({ storyId: 'story-id' }));
		expect(mocks.pinSharedStory).toHaveBeenCalledWith('story-id');
	});

	it('downloads a selected live version without refreshing the latest version', async () => {
		const queryData = { query_old: { columns: ['total'], data: [{ total: 10 }] } };
		mocks.getVersionByNumber.mockResolvedValue({
			storyId: 'story-id',
			title: 'Existing Story',
			code: '# Old version\n<table query_id="query_old" />',
			version: 1,
			isLive: true,
			cacheSchedule: '* * * * *',
		});
		mocks.getQueryDataFromCode.mockResolvedValue(queryData);

		await caller.story.download({
			...EXISTING_STORY,
			format: 'html',
			versionNumber: 1,
		});

		expect(mocks.getStoryQueryData).not.toHaveBeenCalled();
		expect(mocks.getQueryDataFromCode).toHaveBeenCalledWith(
			'chat-id',
			'# Old version\n<table query_id="query_old" />',
		);
		expect(mocks.buildDownloadResponse).toHaveBeenCalledWith(
			'html',
			'Existing Story',
			'# Old version\n<table query_id="query_old" />',
			queryData,
			'MM/dd/yyyy',
			null,
			'story-id',
		);
	});

	it('still refreshes a selected live version when it is latest', async () => {
		const latestVersion = {
			storyId: 'story-id',
			title: 'Existing Story',
			code: '# Latest version',
			version: 2,
			isLive: true,
			cacheSchedule: '* * * * *',
		};
		const queryData = { query_latest: { columns: ['total'], data: [{ total: 20 }] } };
		mocks.getLatestVersionByChatAndSlug.mockResolvedValue(latestVersion);
		mocks.getVersionByNumber.mockResolvedValue(latestVersion);
		mocks.getStoryQueryData.mockResolvedValue({
			queryData,
			code: '# Refreshed latest version',
			cachedAt: new Date(),
		});

		await caller.story.download({
			...EXISTING_STORY,
			format: 'html',
			versionNumber: 2,
		});

		expect(mocks.getStoryQueryData).toHaveBeenCalledWith(
			'chat-id',
			'existing-story',
			'# Latest version',
			true,
			'* * * * *',
			{ viewerUserId: 'user-id' },
		);
		expect(mocks.buildDownloadResponse).toHaveBeenCalledWith(
			'html',
			'Existing Story',
			'# Refreshed latest version',
			queryData,
			'MM/dd/yyyy',
			null,
			'story-id',
		);
	});

	it.each(['update', 'replace'] as const)(
		'denies %s against a missing Story without the creation grant',
		async (action) => {
			mocks.getStoryByChatAndSlug.mockResolvedValue(null);
			mockEffectiveFeatures(['automationCreation']);

			await expect(
				caller.story.createVersion({
					chatId: 'chat-id',
					storySlug: 'missing-story',
					title: 'Missing Story',
					code: '# Missing',
					action,
					basedOnVersion: 1,
				}),
			).rejects.toMatchObject({
				code: 'FORBIDDEN',
				message: 'Story creation is not enabled for your user group.',
			});
			expect(mocks.resolveUserGroupAccess).toHaveBeenCalledWith('project-id', 'user-id');
		},
	);

	it('allows updating an existing Story without the creation grant', async () => {
		mockEffectiveFeatures(['automationCreation']);

		await expect(
			caller.story.createVersion({
				...EXISTING_STORY,
				title: 'Existing Story',
				code: '# Updated',
				action: 'update',
			}),
		).resolves.toEqual({ storyId: 'story-id', version: 2 });
		expect(mocks.resolveUserGroupAccess).not.toHaveBeenCalled();
		expect(mocks.saveStoryInPrivateRoot).not.toHaveBeenCalled();
	});

	describe('story editors', () => {
		beforeEach(() => {
			mocks.getChatOwnerId.mockResolvedValue('owner-id');
			mocks.getStoryShareRole.mockResolvedValue('editor');
		});

		it('lets an editor of a shared story save a version on top of the one they edited', async () => {
			await expect(saveEdit({ basedOnVersion: 2 })).resolves.toEqual({ storyId: 'story-id', version: 2 });

			expect(mocks.getStoryShareRole).toHaveBeenCalledWith('story-id', 'user-id');
			expect(mocks.createStoryVersion).toHaveBeenCalledWith(
				expect.objectContaining({ basedOnVersion: 2, authorId: 'user-id', origin: 'editor' }),
			);
		});

		it('lets an editor read the story they can edit', async () => {
			await expect(caller.story.getLatest(EXISTING_STORY)).resolves.toMatchObject({ version: 2 });
		});

		it('refuses someone the story is shared with as a viewer', async () => {
			mocks.getStoryShareRole.mockResolvedValue('viewer');

			await expect(saveEdit({ basedOnVersion: 2 })).rejects.toMatchObject({ code: 'FORBIDDEN' });
			await expect(caller.story.getLatest(EXISTING_STORY)).rejects.toMatchObject({ code: 'FORBIDDEN' });
			expect(mocks.createStoryVersion).not.toHaveBeenCalled();
		});

		it('refuses a save by hand while someone else is editing the story', async () => {
			vi.mocked(assertStoryEditable).mockRejectedValueOnce(new StoryEditLockedError('Sarah'));

			await expect(saveEdit({ basedOnVersion: 2 })).rejects.toMatchObject({
				code: 'CONFLICT',
				message: expect.stringContaining('Sarah is editing this story'),
			});
			expect(assertStoryEditable).toHaveBeenCalledWith('story-id', {
				userId: 'user-id',
				chatId: null,
				sessionId: null,
			});
			expect(mocks.createStoryVersion).not.toHaveBeenCalled();
		});

		it('holds the edit lock for the tab of an editor', async () => {
			mocks.getStoryOwnerId.mockResolvedValue('owner-id');

			await caller.story.acquireEditLock({ storyId: 'story-id', sessionId: 'tab-1' });

			expect(acquireStoryEditLock).toHaveBeenCalledWith('story-id', {
				userId: 'user-id',
				chatId: null,
				sessionId: 'tab-1',
			});
		});

		it('never gives the edit lock to someone the story is shared with as a viewer', async () => {
			mocks.getStoryOwnerId.mockResolvedValue('owner-id');
			mocks.getStoryShareRole.mockResolvedValue('viewer');

			await expect(
				caller.story.acquireEditLock({ storyId: 'story-id', sessionId: 'tab-1' }),
			).rejects.toMatchObject({ code: 'FORBIDDEN' });
			expect(acquireStoryEditLock).not.toHaveBeenCalled();
		});

		it('never lets an editor change who has access', async () => {
			mocks.getStoryOwnerId.mockResolvedValue('owner-id');

			await expect(
				caller.storyShare.saveShareSettings({ storyId: 'story-id', visibility: 'project' }),
			).rejects.toMatchObject({ code: 'FORBIDDEN' });
		});

		it('reports a conflict instead of overwriting a version saved meanwhile', async () => {
			mocks.createStoryVersion.mockRejectedValue(new StoryVersionConflictError());

			await expect(saveEdit({ basedOnVersion: 1 })).rejects.toMatchObject({ code: 'CONFLICT' });
		});

		it('refuses a replace that does not say which version it is based on', async () => {
			await expect(saveEdit({})).rejects.toMatchObject({ code: 'BAD_REQUEST' });
			expect(mocks.createStoryVersion).not.toHaveBeenCalled();
		});

		function saveEdit(change: { basedOnVersion?: number }) {
			return caller.story.createVersion({
				...EXISTING_STORY,
				title: 'Existing Story',
				code: '# Edited',
				action: 'replace',
				...change,
			});
		}
	});

	describe('standalone stories', () => {
		const STANDALONE_STORY = {
			id: 'story-id',
			chatId: null,
			projectId: 'project-id',
			slug: 'standalone-story',
			title: 'Standalone Story',
			format: 'classic',
		};
		const saveStandaloneEdit = () =>
			caller.story.createStandaloneVersion({ storyId: 'story-id', code: '# Edited', basedOnVersion: 2 });

		it('saves an edit of a standalone story on top of the version it was based on', async () => {
			mocks.getStoryByChatAndSlug.mockResolvedValue(STANDALONE_STORY);
			mocks.createStandaloneVersion.mockResolvedValue({ storyId: 'story-id', version: 3 });

			await expect(saveStandaloneEdit()).resolves.toEqual({ storyId: 'story-id', version: 3 });
			expect(mocks.createStandaloneVersion).toHaveBeenCalledWith(
				expect.objectContaining({
					userId: 'user-id',
					projectId: 'project-id',
					slug: 'standalone-story',
					code: '# Edited',
					basedOnVersion: 2,
					origin: 'editor',
				}),
			);
		});

		it.each([
			['a story that lives in a chat', { chatId: 'chat-id' }, 'NOT_FOUND'],
			['a custom story', { format: 'custom' }, 'BAD_REQUEST'],
		])('refuses to save markdown into %s', async (_label, override, code) => {
			mocks.getStoryByChatAndSlug.mockResolvedValue({ ...STANDALONE_STORY, ...override });

			await expect(saveStandaloneEdit()).rejects.toMatchObject({ code });
			expect(mocks.createStandaloneVersion).not.toHaveBeenCalled();
		});
	});
});

function mockEffectiveFeatures(features: Array<'storyCreation' | 'automationCreation'>): void {
	mocks.resolveUserGroupAccess.mockResolvedValue({
		features,
		toolCallDensityPolicy: {
			defaultDensity: 'detailed',
			canChange: true,
		},
	});
}
