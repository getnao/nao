import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	resolveUserGroupAccess: vi.fn(),
}));

vi.mock('../../src/services/user-group-availability.service', () => ({
	resolveAvailableUserGroupAccess: mocks.resolveUserGroupAccess,
}));
import { env } from '../../src/env';
import {
	appendAgentUserGroupRestrictions,
	assertUserGroupFeature,
	canSeeAdvancedSettings,
	getEffectiveUserGroupAccess,
	getEffectiveUserGroupAccessForUserDetail,
	getEffectiveUserGroupFeatureFlags,
	hasUserGroupFeature,
	resolveAgentUserGroupAccess,
} from '../../src/services/user-group-feature-access.service';

describe('user group feature access service', () => {
	const initialCustomStories = env.BETA_CUSTOM_STORIES_ENABLED;
	const initialSqlEditor = env.BETA_SQL_EDITOR_ENABLED;
	afterEach(() => {
		env.BETA_CUSTOM_STORIES_ENABLED = initialCustomStories;
		env.BETA_SQL_EDITOR_ENABLED = initialSqlEditor;
	});

	beforeEach(() => {
		env.BETA_CUSTOM_STORIES_ENABLED = false;
		vi.clearAllMocks();
		mocks.resolveUserGroupAccess.mockResolvedValue(resolvedGroupAccess);
	});

	it('formats resolved group policies as effective access', async () => {
		await expect(getEffectiveUserGroupAccess('project-id', 'user-id', 'user')).resolves.toEqual({
			features: {
				storyCreation: true,
				customStoryCreation: false,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
				storyGuestSharing: false,
			},
			toolCallDensityPolicy: {
				defaultDensity: 'compact',
				canChange: false,
			},
			canSeeAdvancedSettings: false,
			canUseAdvancedContextExplorer: false,
			databaseAccess: { mode: 'restricted', strict: false, grants: [], patterns: [] },
			docsAccess: { mode: 'restricted', grants: [{ kind: 'folder', path: 'finance' }] },
		});
		expect(mocks.resolveUserGroupAccess).toHaveBeenCalledWith('project-id', 'user-id');
	});

	it('returns typed flags for effective grants', async () => {
		await expect(getEffectiveUserGroupFeatureFlags('project-id', 'user-id')).resolves.toEqual({
			storyCreation: true,
			customStoryCreation: false,
			automationCreation: false,
			personalSkills: false,
			sqlEditor: false,
			storyGuestSharing: false,
		});
		await expect(getEffectiveUserGroupAccess('project-id', 'user-id', 'user')).resolves.toMatchObject({
			databaseAccess: { mode: 'restricted', strict: false, grants: [], patterns: [] },
			docsAccess: { mode: 'restricted', grants: [{ kind: 'folder', path: 'finance' }] },
			toolCallDensityPolicy: {
				defaultDensity: 'compact',
				canChange: false,
			},
		});
	});

	it('returns row policies for the admin user detail', async () => {
		await expect(getEffectiveUserGroupAccessForUserDetail('project-id', 'user-id', 'user')).resolves.toMatchObject({
			rowPolicies: [{ version: 1, policies: [] }],
		});
	});

	it('resolves advanced settings visibility from the role and the user groups', async () => {
		await expect(getEffectiveUserGroupAccess('project-id', 'user-id', 'admin')).resolves.toMatchObject({
			canSeeAdvancedSettings: true,
		});

		mocks.resolveUserGroupAccess.mockResolvedValue({ ...resolvedGroupAccess, showAllSettings: true });
		await expect(getEffectiveUserGroupAccess('project-id', 'user-id', 'user')).resolves.toMatchObject({
			canSeeAdvancedSettings: true,
		});
		await expect(getEffectiveUserGroupAccess('project-id', 'user-id', 'viewer')).resolves.toMatchObject({
			canSeeAdvancedSettings: false,
		});
	});

	it.each([
		{ role: 'admin', groupsGrant: false, expected: true },
		{ role: 'context_admin', groupsGrant: true, expected: true },
		{ role: 'context_admin', groupsGrant: false, expected: false },
		{ role: 'user', groupsGrant: true, expected: false },
	] as const)(
		'gives the File Explorer to a $role when groups grant it: $groupsGrant',
		async ({ role, groupsGrant, expected }) => {
			mocks.resolveUserGroupAccess.mockResolvedValue({
				...resolvedGroupAccess,
				advancedContextExplorer: groupsGrant,
			});
			await expect(getEffectiveUserGroupAccess('project-id', 'user-id', role)).resolves.toMatchObject({
				canUseAdvancedContextExplorer: expected,
			});
		},
	);

	it('denies advanced settings to users whose groups hide them', async () => {
		await expect(canSeeAdvancedSettings('project-id', 'user-id', 'user')).resolves.toBe(false);
		await expect(canSeeAdvancedSettings('project-id', 'user-id', 'context_admin')).resolves.toBe(true);
	});

	it('allows and denies feature checks', async () => {
		await expect(hasUserGroupFeature('project-id', 'user-id', 'storyCreation')).resolves.toBe(true);
		await expect(assertUserGroupFeature('project-id', 'user-id', 'automationCreation')).rejects.toMatchObject({
			codeMessage: 'FORBIDDEN',
			message: 'Automation creation is not enabled for your user group.',
		});
	});

	it('prepares tool-aware agent restrictions from canonical feature flags', () => {
		expect(resolveAgentUserGroupAccess([], { story: {}, execute_sql: {} })).toEqual({
			features: {
				storyCreation: false,
				customStoryCreation: false,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
				storyGuestSharing: false,
			},
			restrictedFeatures: ['storyCreation', 'automationCreation'],
		});
		expect(resolveAgentUserGroupAccess([], { execute_sql: {}, custom: {} })).toEqual({
			features: {
				storyCreation: false,
				customStoryCreation: false,
				automationCreation: false,
				personalSkills: false,
				sqlEditor: false,
				storyGuestSharing: false,
			},
			restrictedFeatures: ['automationCreation'],
		});
	});

	it('adds all relevant agent restrictions under one heading', () => {
		const access = resolveAgentUserGroupAccess([], { story: {}, execute_sql: {} });
		const prompt = appendAgentUserGroupRestrictions('Custom project prompt', access);

		expect(prompt).toContain('Custom project prompt');
		expect(prompt).toContain('## User group permissions');
		expect(prompt).toContain('Do not attempt or offer to create a new Story');
		expect(prompt).toContain('You may update or replace existing Stories');
		expect(prompt).toContain('Automation creation is unavailable');
		expect(prompt).toContain('user can still view and manage existing Automations');
		expect(prompt.match(/## User group permissions/g)).toHaveLength(1);
	});

	it('restricts custom stories only while the instance offers them', () => {
		const storiesOnly = resolveAgentUserGroupAccess(['storyCreation', 'automationCreation'], { story: {} });
		expect(storiesOnly.restrictedFeatures).toEqual([]);

		env.BETA_CUSTOM_STORIES_ENABLED = true;
		expect(
			resolveAgentUserGroupAccess(['storyCreation', 'automationCreation'], { story: {} }).restrictedFeatures,
		).toEqual(['customStoryCreation']);
	});

	it.each([true, false])(
		'grants the SQL editor of a group only while the instance offers it: %s',
		async (offered) => {
			env.BETA_SQL_EDITOR_ENABLED = offered;
			mocks.resolveUserGroupAccess.mockResolvedValue({ ...resolvedGroupAccess, features: ['sqlEditor'] });

			await expect(hasUserGroupFeature('project-id', 'user-id', 'sqlEditor')).resolves.toBe(offered);
		},
	);

	it('omits allowed and tool-irrelevant agent restrictions', () => {
		const allowed = resolveAgentUserGroupAccess(['storyCreation', 'automationCreation'], { story: {} });
		expect(appendAgentUserGroupRestrictions('Allowed prompt', allowed)).toBe('Allowed prompt');

		const automationOnly = resolveAgentUserGroupAccess([], { execute_sql: {} });
		const prompt = appendAgentUserGroupRestrictions('Prompt', automationOnly);
		expect(prompt).not.toContain('Story creation through the agent is unavailable');
		expect(prompt).toContain('Automation creation is unavailable');
	});
});

const resolvedGroupAccess = {
	features: ['storyCreation'],
	databaseAccess: { mode: 'restricted', strict: false, grants: [], patterns: [] },
	docsAccess: { mode: 'restricted', grants: [{ kind: 'folder', path: 'finance' }] },
	rowPolicies: [{ version: 1, policies: [] }],
	toolCallDensityPolicy: {
		defaultDensity: 'compact',
		canChange: false,
	},
	showAllSettings: false,
	advancedContextExplorer: false,
};
