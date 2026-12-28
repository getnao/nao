import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	addProjectMember: vi.fn(),
	addTeamMembers: vi.fn(),
	capturePostHogEvent: vi.fn(),
	dismissGithubStarPrompt: vi.fn(),
	getUserName: vi.fn(),
	getUserPreferences: vi.fn(),
	getUserProfile: vi.fn(),
	getUserRoleInProject: vi.fn(),
	hasFeature: vi.fn(),
	isGroupsConfigManaged: vi.fn(async () => false),
	isUserConfinedToOrganization: vi.fn(),
	organizationRoleMappingActive: false,
	reconcileGroupsMembershipsForUser: vi.fn(),
	updateProjectMemberRole: vi.fn(),
	updateUser: vi.fn(),
	updateUserPreferences: vi.fn(),
	UserGroupQueryError: class UserGroupQueryError extends Error {
		constructor(
			public readonly code: 'NOT_FOUND' | 'BAD_REQUEST' | 'CONFLICT',
			message: string,
		) {
			super(message);
		}
	},
	validateAssignableUserGroupIds: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/memory', () => ({}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', orgId: 'org-id', name: 'Project', path: '/project' })),
	getProjectMember: vi.fn(),
	getUserRoleInProject: mocks.getUserRoleInProject,
	checkProjectHasMoreThanOneAdmin: vi.fn(async () => true),
	updateProjectMemberRole: mocks.updateProjectMemberRole,
}));
vi.mock('../../src/queries/user.queries', () => ({
	getUserProfile: mocks.getUserProfile,
	getUserName: mocks.getUserName,
	updateUser: mocks.updateUser,
	isUserConfinedToOrganization: mocks.isUserConfinedToOrganization,
}));
vi.mock('../../src/queries/user-group.queries', () => ({
	UserGroupQueryError: mocks.UserGroupQueryError,
	validateAssignableUserGroupIds: mocks.validateAssignableUserGroupIds,
}));
vi.mock('../../src/queries/groups-config.queries', () => ({
	isGroupsConfigManaged: mocks.isGroupsConfigManaged,
}));
vi.mock('../../src/queries/user-preference.queries', () => ({
	getUserPreferences: mocks.getUserPreferences,
	updateUserPreferences: mocks.updateUserPreferences,
}));
vi.mock('../../src/services/context-explorer-git.service', () => ({ cleanupContextWorktree: vi.fn() }));
vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: { userGroups: 'user-groups' },
}));
vi.mock('../../src/services/github-star-prompt.service', () => ({
	dismissGithubStarPrompt: mocks.dismissGithubStarPrompt,
	shouldShowGithubStarPrompt: vi.fn(),
}));
vi.mock('../../src/services/groups-config-apply.service', () => ({
	CODE_MANAGED_GROUPS_MESSAGE: 'Groups are managed in code.',
	reconcileGroupsMembershipsForUser: mocks.reconcileGroupsMembershipsForUser,
}));
vi.mock('../../src/services/posthog', () => ({
	posthog: { capture: mocks.capturePostHogEvent },
	PostHogEvent: {
		GithubStarClicked: 'github_star_clicked',
		GithubStarPromptDismissed: 'github_star_prompt_dismissed',
	},
}));
vi.mock('../../src/services/membership.service', () => ({
	addProjectMember: mocks.addProjectMember,
}));
vi.mock('../../src/services/team-member', () => ({ addTeamMembers: mocks.addTeamMembers }));
vi.mock('../../src/services/user-group-availability.service', () => ({
	validateAssignableUserGroupIds: mocks.validateAssignableUserGroupIds,
}));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isOrganizationRoleMappingActive: vi.fn(async () => mocks.organizationRoleMappingActive),
}));
vi.mock('../../src/utils/email-builders', () => ({ buildUserAddedEmail: vi.fn() }));

import { router } from '../../src/trpc/trpc';
import { userRoutes } from '../../src/trpc/user.routes';
import type { StoredUserPreferences } from '../../src/types/usage';

const testRouter = router(userRoutes);
const CALLER_ID = 'caller-id';
const caller = createTestCaller(testRouter, { userId: CALLER_ID });

beforeEach(() => {
	vi.resetAllMocks();
	mocks.organizationRoleMappingActive = false;
});

describe('user.get', () => {
	beforeEach(() => {
		mocks.getUserProfile.mockImplementation(async (userId: string) => ({
			id: userId,
			name: 'Someone',
			email: 'someone@example.com',
			image: null,
		}));
	});

	it('refuses an admin reading a user outside their project', async () => {
		mockRoles({ [CALLER_ID]: 'admin' });

		await expect(caller.get({ userId: 'foreign-user-id' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(mocks.getUserProfile).not.toHaveBeenCalled();
	});

	it('refuses a non-admin reading another project member', async () => {
		mockRoles({ [CALLER_ID]: 'user', 'member-id': 'user' });

		await expect(caller.get({ userId: 'member-id' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.getUserProfile).not.toHaveBeenCalled();
	});

	it('lets an admin read a member of their project', async () => {
		mockRoles({ [CALLER_ID]: 'admin', 'member-id': 'viewer' });

		await expect(caller.get({ userId: 'member-id' })).resolves.toMatchObject({ id: 'member-id' });
		expect(mocks.getUserRoleInProject).toHaveBeenCalledWith('project-id', 'member-id');
	});

	it('lets any user read their own profile', async () => {
		mockRoles({ [CALLER_ID]: 'viewer' });

		await expect(caller.get({ userId: CALLER_ID })).resolves.toMatchObject({ id: CALLER_ID });
	});
});

describe('chat panel sections in user preferences', () => {
	let storedPreferences: StoredUserPreferences;

	beforeEach(() => {
		storedPreferences = {};
		mocks.getUserPreferences.mockImplementation(async () => storedPreferences);
		mocks.updateUserPreferences.mockImplementation(async (_userId, update: StoredUserPreferences) => {
			storedPreferences = { ...storedPreferences, ...update };
			return storedPreferences;
		});
	});

	it.each([
		{ savedWhen: 'before charts existed', savedThroughRoute: false, expected: ['queries', 'files', 'charts'] },
		{ savedWhen: 'once charts existed', savedThroughRoute: true, expected: ['queries', 'files'] },
	])('shows $expected for sections saved $savedWhen', async ({ savedThroughRoute, expected }) => {
		if (savedThroughRoute) {
			await caller.updatePreferences({ chatPanelSections: ['queries', 'files'] });
		} else {
			storedPreferences = { chatPanelSections: ['queries', 'files'] };
		}

		await expect(caller.getPreferences()).resolves.toEqual({ chatPanelSections: expected });
	});
});

describe('user.dismissGithubStarPrompt', () => {
	it.each([
		{ starred: true, expectedEvent: 'github_star_clicked' },
		{ starred: false, expectedEvent: 'github_star_prompt_dismissed' },
	])('dismisses the prompt and tracks $expectedEvent when starred=$starred', async ({ starred, expectedEvent }) => {
		await caller.dismissGithubStarPrompt({ starred });

		expect(mocks.dismissGithubStarPrompt).toHaveBeenCalledWith(CALLER_ID);
		expect(mocks.capturePostHogEvent.mock.calls).toEqual([[CALLER_ID, expectedEvent]]);
	});
});

describe('user.modify', () => {
	beforeEach(() => {
		mocks.getUserName.mockResolvedValue('Original Name');
		mocks.isUserConfinedToOrganization.mockResolvedValue(true);
	});

	it('refuses an admin renaming a user outside their project', async () => {
		mockRoles({ [CALLER_ID]: 'admin' });

		await expect(caller.modify({ userId: 'foreign-user-id', name: 'Pwned' })).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
		expect(mocks.updateUser).not.toHaveBeenCalled();
		expect(mocks.updateProjectMemberRole).not.toHaveBeenCalled();
	});

	it('lets an admin rename a member of their project', async () => {
		mockRoles({ [CALLER_ID]: 'admin', 'member-id': 'user' });

		await caller.modify({ userId: 'member-id', name: 'New Name' });
		expect(mocks.updateUser).toHaveBeenCalledWith('member-id', 'New Name');
		expect(mocks.isUserConfinedToOrganization).toHaveBeenCalledWith('member-id', 'org-id');
	});

	it('refuses an admin renaming a project member who also belongs to another organization', async () => {
		mockRoles({ [CALLER_ID]: 'admin', 'member-id': 'user' });
		mocks.isUserConfinedToOrganization.mockResolvedValue(false);

		await expect(caller.modify({ userId: 'member-id', name: 'Pwned', newRole: 'viewer' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.updateUser).not.toHaveBeenCalled();
		expect(mocks.updateProjectMemberRole).not.toHaveBeenCalled();
	});

	it('lets an admin rename themselves whatever else they belong to', async () => {
		mockRoles({ [CALLER_ID]: 'admin' });
		mocks.isUserConfinedToOrganization.mockResolvedValue(false);

		await caller.modify({ userId: CALLER_ID, name: 'New Name' });
		expect(mocks.updateUser).toHaveBeenCalledWith(CALLER_ID, 'New Name');
	});
});

describe('add user to project groups', () => {
	beforeEach(() => {
		mocks.getUserRoleInProject.mockResolvedValue('admin');
		mocks.getUserName.mockResolvedValue('Existing User');
		mocks.hasFeature.mockResolvedValue(true);
		mocks.validateAssignableUserGroupIds.mockImplementation(async (_projectId, groupIds) => groupIds);
		mocks.addTeamMembers.mockImplementation(async ({ addMember }) => {
			await addMember('added-user-id');
			return [{ email: 'added@example.com', status: 'added', name: 'Added User' }];
		});
	});

	it('allows project role changes while organization roles are managed by the identity provider', async () => {
		mocks.organizationRoleMappingActive = true;

		await expect(caller.modify({ userId: 'member-id', newRole: 'viewer' })).resolves.toBeUndefined();
		expect(mocks.updateProjectMemberRole).toHaveBeenCalledWith('project-id', 'member-id', 'viewer');
	});

	it('rejects organization role changes through the editability helper when managed by the identity provider', async () => {
		mocks.organizationRoleMappingActive = true;
		const { assertOrganizationRolesAreEditable } = await import('../../src/trpc/trpc');

		await expect(assertOrganizationRolesAreEditable()).rejects.toMatchObject({
			code: 'FORBIDDEN',
			message: 'Organization roles are managed by your identity provider and cannot be changed here.',
		});
	});

	it('preserves unlicensed onboarding when no groups are selected', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(caller.addUserToProject({ members: [{ email: 'added@example.com' }] })).resolves.toMatchObject([
			{ status: 'added' },
		]);
		expect(mocks.hasFeature).not.toHaveBeenCalled();
		expect(mocks.validateAssignableUserGroupIds).not.toHaveBeenCalled();
		expect(mocks.addProjectMember).toHaveBeenCalledWith(
			{ userId: 'added-user-id', projectId: 'project-id', role: expect.any(String) },
			[],
		);
		expect(mocks.addProjectMember).toHaveBeenCalledOnce();
	});

	it('adds a user with selected groups without unlimited entitlement', async () => {
		mocks.hasFeature.mockResolvedValue(false);

		await expect(
			caller.addUserToProject({ members: [{ email: 'added@example.com' }], groupIds: ['analysts'] }),
		).resolves.toMatchObject([{ status: 'added' }]);
		expect(mocks.validateAssignableUserGroupIds).toHaveBeenCalledWith('project-id', ['analysts']);
		expect(mocks.addTeamMembers).toHaveBeenCalledOnce();
		expect(mocks.addProjectMember).toHaveBeenCalledWith(
			{ userId: 'added-user-id', projectId: 'project-id', role: expect.any(String) },
			['analysts'],
		);
		expect(mocks.addProjectMember).toHaveBeenCalledOnce();
		expect(mocks.hasFeature).not.toHaveBeenCalled();
	});

	it.each(['missing-group', 'foreign-group', 'all-users'])(
		'rejects %s before user or membership mutations',
		async (groupId) => {
			mocks.validateAssignableUserGroupIds.mockRejectedValueOnce(
				new mocks.UserGroupQueryError(
					'BAD_REQUEST',
					'One or more user groups cannot be assigned to this user.',
				),
			);

			await expect(
				caller.addUserToProject({ members: [{ email: 'added@example.com' }], groupIds: [groupId] }),
			).rejects.toMatchObject({ code: 'BAD_REQUEST' });
			expect(mocks.addTeamMembers).not.toHaveBeenCalled();
			expect(mocks.addProjectMember).not.toHaveBeenCalled();
		},
	);

	it('deduplicates valid groups and adds the project and group memberships atomically', async () => {
		await caller.addUserToProject({
			members: [{ email: 'added@example.com' }],
			groupIds: ['analysts', 'analysts', 'finance'],
		});

		expect(mocks.hasFeature).not.toHaveBeenCalled();
		expect(mocks.validateAssignableUserGroupIds).toHaveBeenCalledWith('project-id', ['analysts', 'finance']);
		expect(mocks.addProjectMember).toHaveBeenCalledWith(
			{
				userId: 'added-user-id',
				projectId: 'project-id',
				role: expect.any(String),
			},
			['analysts', 'finance'],
		);
	});
});

function mockRoles(roles: Record<string, string>) {
	mocks.getUserRoleInProject.mockImplementation(async (_projectId: string, userId: string) => roles[userId] ?? null);
}
