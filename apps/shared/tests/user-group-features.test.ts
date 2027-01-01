import { describe, expect, it } from 'vitest';

import {
	canRoleManagePersonalSkills,
	canRoleSeeAdvancedSettings,
	canRoleUseAdvancedContextExplorer,
	DEFAULT_GROUP_SHARE_TARGETS,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	DEFAULT_USER_GROUP_CONFIG,
	DEFAULT_USER_GROUP_FEATURES,
	parseStoredUserGroupConfig,
	resolveGroupShareTargetIds,
	resolvePreloadedSkills,
	resolveProjectSharingPermission,
	resolveSemanticLayerModeOverride,
	serializeUserGroupConfig,
	USER_GROUP_FEATURES,
} from '../src/user-group-features';

describe('user group configuration', () => {
	it('uses canonical v2 configuration for new groups', () => {
		expect(DEFAULT_USER_GROUP_CONFIG).toEqual({
			version: 2,
			features: [],
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: true,
			},
		});
	});

	it('serializes canonical v2 configuration without compact-mode', () => {
		expect(
			serializeUserGroupConfig(
				['storyCreation', 'automationCreation', 'compact-mode'],
				{
					defaultDensity: 'compact',
					canChange: false,
				},
				'inherit',
				true,
			),
		).toEqual({
			version: 2,
			features: ['storyCreation', 'automationCreation'],
			toolCallDensity: {
				defaultDensity: 'compact',
				canChange: false,
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: true,
			preloadedSkills: [],
		});
		expect(USER_GROUP_FEATURES).toEqual([
			'storyCreation',
			'customStoryCreation',
			'automationCreation',
			'personalSkills',
			'sqlEditor',
			'storyGuestSharing',
		]);
	});

	it('leaves the opt-in features out of what a new All Users group grants', () => {
		expect(DEFAULT_USER_GROUP_FEATURES).toEqual(['storyCreation', 'customStoryCreation', 'automationCreation']);
	});

	it('serializes the project sharing permission', () => {
		expect(serializeUserGroupConfig([], { defaultDensity: 'detailed', canChange: true }, 'blocked')).toMatchObject({
			projectSharing: 'blocked',
		});
	});

	it('reads share targets and falls back to the own group for invalid ones', () => {
		const stored = { version: 2, features: [], toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY };
		expect(
			parseStoredUserGroupConfig({
				...stored,
				shareTargets: { includeOwnGroup: false, groupIds: ['client-b', 'client-b', 42, ''] },
			}).shareTargets,
		).toEqual({ includeOwnGroup: false, groupIds: ['client-b'] });
		expect(parseStoredUserGroupConfig({ ...stored, shareTargets: 'everyone' }).shareTargets).toEqual(
			DEFAULT_GROUP_SHARE_TARGETS,
		);
	});

	it('resolves the custom groups a group may share with', () => {
		const customGroupIds = new Set(['client-a', 'client-b']);
		expect(
			resolveGroupShareTargetIds(
				{ id: 'client-a', shareTargets: { includeOwnGroup: true, groupIds: ['client-b', 'deleted'] } },
				customGroupIds,
			),
		).toEqual(['client-a', 'client-b']);
		expect(
			resolveGroupShareTargetIds(
				{ id: 'client-a', shareTargets: { includeOwnGroup: false, groupIds: ['client-b'] } },
				customGroupIds,
			),
		).toEqual(['client-b']);
	});

	it('serializes trimmed, deduplicated preloaded skills', () => {
		expect(
			serializeUserGroupConfig([], DEFAULT_TOOL_CALL_DENSITY_POLICY, 'inherit', false, [
				' revenue ',
				'churn',
				'revenue',
				'',
			]),
		).toMatchObject({ preloadedSkills: ['revenue', 'churn'] });
	});

	it('reads preloaded skills and ignores invalid entries', () => {
		expect(
			parseStoredUserGroupConfig({
				version: 2,
				features: [],
				toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY,
				preloadedSkills: ['revenue', 42, ' churn '],
			}).preloadedSkills,
		).toEqual(['revenue', 'churn']);
		expect(
			parseStoredUserGroupConfig({ version: 2, features: [], toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY })
				.preloadedSkills,
		).toEqual([]);
	});

	it('reads canonical v2 configuration', () => {
		expect(
			parseStoredUserGroupConfig({
				version: 2,
				features: ['storyCreation', 'automationCreation'],
				toolCallDensity: {
					defaultDensity: 'compact',
					canChange: true,
				},
				projectSharing: 'allowed',
				showAllSettings: true,
			}),
		).toEqual({
			features: ['storyCreation', 'automationCreation'],
			toolCallDensity: {
				defaultDensity: 'compact',
				canChange: true,
			},
			projectSharing: 'allowed',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: true,
			preloadedSkills: [],
			advancedContextExplorer: false,
			semanticLayerMode: null,
		});
	});

	it('round-trips a semantic layer override and treats missing or invalid values as project default', () => {
		const stored = serializeUserGroupConfig(
			[],
			DEFAULT_TOOL_CALL_DENSITY_POLICY,
			'inherit',
			false,
			[],
			DEFAULT_GROUP_SHARE_TARGETS,
			undefined,
			'exclusive',
		);

		expect(stored).toMatchObject({ semanticLayerMode: 'exclusive' });
		expect(parseStoredUserGroupConfig(stored).semanticLayerMode).toBe('exclusive');
		expect(parseStoredUserGroupConfig(DEFAULT_USER_GROUP_CONFIG).semanticLayerMode).toBeNull();
		expect(
			parseStoredUserGroupConfig({
				...DEFAULT_USER_GROUP_CONFIG,
				semanticLayerMode: 'unknown',
			}).semanticLayerMode,
		).toBeNull();
	});

	it.each([
		['hidden', 'hidden'],
		['focused', 'focused'],
		['compact', 'compact'],
		['verbose', 'detailed'],
	])('reads a stored %s default density as %s', (stored, expected) => {
		const config = parseStoredUserGroupConfig({
			version: 2,
			features: [],
			toolCallDensity: { defaultDensity: stored, canChange: true },
		});

		expect(config.toolCallDensity.defaultDensity).toBe(expected);
	});
	it.each(['showAllSettings', 'advancedContextExplorer'] as const)(
		'grants %s to All Users and not to custom groups until configured',
		(setting) => {
			const storedBeforeSettingExisted = {
				version: 2,
				features: [],
				toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY,
			};

			expect(parseStoredUserGroupConfig(storedBeforeSettingExisted, true)[setting]).toBe(true);
			expect(parseStoredUserGroupConfig(storedBeforeSettingExisted, false)[setting]).toBe(false);
			expect(parseStoredUserGroupConfig(['story-creation'], true)[setting]).toBe(true);
		},
	);

	it.each(['showAllSettings', 'advancedContextExplorer'] as const)(
		'keeps the saved %s over the group default',
		(setting) => {
			const stored = (value: boolean) => ({
				version: 2,
				features: [],
				toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY,
				[setting]: value,
			});

			expect(parseStoredUserGroupConfig(stored(false), true)[setting]).toBe(false);
			expect(parseStoredUserGroupConfig(stored(true), false)[setting]).toBe(true);
		},
	);

	it('leaves the File Explorer setting out of the stored config until it is chosen', () => {
		expect(serializeUserGroupConfig([], DEFAULT_TOOL_CALL_DENSITY_POLICY)).not.toHaveProperty(
			'advancedContextExplorer',
		);
		expect(
			serializeUserGroupConfig([], DEFAULT_TOOL_CALL_DENSITY_POLICY, 'inherit', false, [], undefined, false),
		).toMatchObject({ advancedContextExplorer: false });
	});

	it('inherits project sharing when the stored permission is missing or unknown', () => {
		const toolCallDensity = { defaultDensity: 'detailed', canChange: true };
		expect(parseStoredUserGroupConfig({ version: 2, features: [], toolCallDensity }).projectSharing).toBe(
			'inherit',
		);
		expect(
			parseStoredUserGroupConfig({ version: 2, features: [], toolCallDensity, projectSharing: 'everyone' })
				.projectSharing,
		).toBe('inherit');
	});

	it('maps legacy compact-mode to an unlocked detailed policy', () => {
		expect(parseStoredUserGroupConfig(['story-creation', 'compact-mode'])).toEqual({
			features: ['storyCreation'],
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: true,
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: false,
			preloadedSkills: [],
			advancedContextExplorer: false,
			semanticLayerMode: null,
		});
	});

	it('maps legacy configuration without compact-mode to a locked detailed policy', () => {
		expect(parseStoredUserGroupConfig(['story-creation'])).toEqual({
			features: ['storyCreation'],
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: false,
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: false,
			preloadedSkills: [],
			advancedContextExplorer: false,
			semanticLayerMode: null,
		});
	});

	it.each([
		['stories', 'storyCreation'],
		['story-creation', 'storyCreation'],
		['automations', 'automationCreation'],
		['automation-creation', 'automationCreation'],
	])('normalizes the legacy %s alias', (alias, feature) => {
		expect(parseStoredUserGroupConfig([alias])).toEqual({
			features: [feature],
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: false,
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: false,
			preloadedSkills: [],
			advancedContextExplorer: false,
			semanticLayerMode: null,
		});
	});

	it('removes unknown legacy features', () => {
		expect(parseStoredUserGroupConfig(['unknown'])).toEqual({
			features: [],
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: false,
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: false,
			preloadedSkills: [],
			advancedContextExplorer: false,
			semanticLayerMode: null,
		});
	});
});

describe('resolveSemanticLayerModeOverride', () => {
	it.each([
		{ modes: [], expected: null },
		{ modes: [null, null], expected: null },
		{ modes: ['exclusive', 'exclusive'], expected: 'exclusive' },
		{ modes: ['disabled', 'disabled'], expected: 'disabled' },
		{ modes: ['prioritized'], expected: 'prioritized' },
		{ modes: ['exclusive', 'disabled'], expected: 'prioritized' },
		{ modes: ['exclusive', 'prioritized'], expected: 'prioritized' },
	] as const)('resolves $modes to $expected', ({ modes, expected }) => {
		expect(resolveSemanticLayerModeOverride(modes)).toBe(expected);
	});
});

describe('canRoleSeeAdvancedSettings', () => {
	it('follows the groups only for the User role', () => {
		expect(canRoleSeeAdvancedSettings('user', true)).toBe(true);
		expect(canRoleSeeAdvancedSettings('user', false)).toBe(false);
	});

	it('always shows advanced settings to admins and context admins', () => {
		expect(canRoleSeeAdvancedSettings('admin', false)).toBe(true);
		expect(canRoleSeeAdvancedSettings('context_admin', false)).toBe(true);
	});

	it('never shows advanced settings to viewers or users without a role', () => {
		expect(canRoleSeeAdvancedSettings('viewer', true)).toBe(false);
		expect(canRoleSeeAdvancedSettings(null, true)).toBe(false);
		expect(canRoleSeeAdvancedSettings(undefined, true)).toBe(false);
	});
});

describe('resolvePreloadedSkills', () => {
	it('puts All Users first, then the other groups by name, without duplicates', () => {
		expect(
			resolvePreloadedSkills([
				{ isDefault: false, name: 'Sales', preloadedSkills: ['pipeline', 'revenue'] },
				{ isDefault: false, name: 'Finance', preloadedSkills: ['revenue-recognition'] },
				{ isDefault: true, name: 'All Users', preloadedSkills: ['revenue'] },
			]),
		).toEqual(['revenue', 'revenue-recognition', 'pipeline']);
	});
});

describe('resolveProjectSharingPermission', () => {
	const allUsers = (projectSharing: 'inherit' | 'allowed' | 'blocked') => ({ isDefault: true, projectSharing });
	const group = (projectSharing: 'inherit' | 'allowed' | 'blocked') => ({ isDefault: false, projectSharing });

	it('falls back to the All Users default when no group overrides it', () => {
		expect(resolveProjectSharingPermission([allUsers('inherit'), group('inherit')])).toBe(true);
		expect(resolveProjectSharingPermission([allUsers('allowed')])).toBe(true);
		expect(resolveProjectSharingPermission([allUsers('blocked'), group('inherit')])).toBe(false);
	});

	it('lets an explicit allow override a restrictive default', () => {
		expect(resolveProjectSharingPermission([allUsers('blocked'), group('allowed')])).toBe(true);
	});

	it('lets an explicit block win over any explicit allow', () => {
		expect(resolveProjectSharingPermission([allUsers('allowed'), group('allowed'), group('blocked')])).toBe(false);
	});
});

describe('canRoleUseAdvancedContextExplorer', () => {
	it.each([
		{ role: 'admin', groupsGrant: false, expected: true },
		{ role: 'context_admin', groupsGrant: true, expected: true },
		{ role: 'context_admin', groupsGrant: false, expected: false },
		{ role: 'user', groupsGrant: true, expected: false },
		{ role: 'viewer', groupsGrant: true, expected: false },
		{ role: null, groupsGrant: true, expected: false },
	] as const)('gives $role the File Explorer: $expected when groups grant it: $groupsGrant', (testCase) => {
		expect(canRoleUseAdvancedContextExplorer(testCase.role, testCase.groupsGrant)).toBe(testCase.expected);
	});
});

describe('canRoleManagePersonalSkills', () => {
	it.each([
		{ role: 'admin', groupsGrant: false, expected: true },
		{ role: 'context_admin', groupsGrant: false, expected: true },
		{ role: 'user', groupsGrant: true, expected: true },
		{ role: 'user', groupsGrant: false, expected: false },
		{ role: 'viewer', groupsGrant: true, expected: false },
		{ role: null, groupsGrant: true, expected: false },
	] as const)('lets $role write personal skills: $expected when groups grant it: $groupsGrant', (testCase) => {
		expect(canRoleManagePersonalSkills(testCase.role, testCase.groupsGrant)).toBe(testCase.expected);
	});
});
