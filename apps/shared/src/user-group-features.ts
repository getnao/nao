import {
	MAX_PRELOADED_SKILLS,
	SEMANTIC_LAYER_MODES,
	type SemanticLayerMode,
	TOOL_CALL_DENSITIES,
	type ToolCallDensity,
	type UserRole,
} from './types';

export const USER_GROUP_FEATURES = [
	'storyCreation',
	'customStoryCreation',
	'automationCreation',
	'personalSkills',
	'sqlEditor',
	'storyGuestSharing',
] as const;

export type UserGroupFeature = (typeof USER_GROUP_FEATURES)[number];

const OPT_IN_USER_GROUP_FEATURES: ReadonlySet<UserGroupFeature> = new Set([
	'personalSkills',
	'sqlEditor',
	'storyGuestSharing',
]);

/** What a new project's All Users group grants: everything but the opt-in features, which an admin turns on per group. */
export const DEFAULT_USER_GROUP_FEATURES: readonly UserGroupFeature[] = USER_GROUP_FEATURES.filter(
	(feature) => !OPT_IN_USER_GROUP_FEATURES.has(feature),
);

export const PROJECT_SHARING_PERMISSIONS = ['inherit', 'allowed', 'blocked'] as const;

export type ProjectSharingPermission = (typeof PROJECT_SHARING_PERMISSIONS)[number];

/** The custom groups members of a group may share with when they cannot share with the entire project. */
export interface GroupShareTargets {
	includeOwnGroup: boolean;
	groupIds: string[];
}

export const DEFAULT_GROUP_SHARE_TARGETS: GroupShareTargets = { includeOwnGroup: true, groupIds: [] };

export interface ToolCallDensityPolicy {
	defaultDensity: ToolCallDensity;
	canChange: boolean;
}

export interface UserGroupConfig {
	features: UserGroupFeature[];
	toolCallDensity: ToolCallDensityPolicy;
	showAllSettings: boolean;
	projectSharing: ProjectSharingPermission;
	shareTargets: GroupShareTargets;
	preloadedSkills: string[];
	advancedContextExplorer: boolean;
	semanticLayerMode: SemanticLayerMode | null;
}

export type StoredUserGroupConfig =
	| readonly string[]
	| {
			version: 2;
			features: UserGroupFeature[];
			toolCallDensity: ToolCallDensityPolicy;
			showAllSettings?: boolean;
			projectSharing?: ProjectSharingPermission;
			shareTargets?: GroupShareTargets;
			preloadedSkills?: string[];
			advancedContextExplorer?: boolean;
			semanticLayerMode?: SemanticLayerMode | null;
	  };

export const DEFAULT_TOOL_CALL_DENSITY_POLICY: ToolCallDensityPolicy = {
	defaultDensity: 'detailed',
	canChange: true,
};

export const DEFAULT_USER_GROUP_NAME = 'All Users';
export const FREE_CUSTOM_USER_GROUP_LIMIT = 3;

export const DEFAULT_USER_GROUP_CONFIG: StoredUserGroupConfig = {
	version: 2,
	features: [],
	toolCallDensity: DEFAULT_TOOL_CALL_DENSITY_POLICY,
};

export interface UserGroupFeatureDefinition {
	key: UserGroupFeature;
	label: string;
	description: string;
	requires?: UserGroupFeature;
}

export const USER_GROUP_FEATURE_DEFINITIONS: ReadonlyArray<UserGroupFeatureDefinition> = [
	{
		key: 'storyCreation',
		label: 'Stories',
		description: 'Allow the user to create new stories',
	},
	{
		key: 'customStoryCreation',
		label: 'Custom stories',
		description: 'Allow the user to create custom stories that work as data apps',
		requires: 'storyCreation',
	},
	{
		key: 'automationCreation',
		label: 'Automations',
		description: 'Allow the user to create new automations',
	},
	{
		key: 'personalSkills',
		label: 'Personal skills',
		description: 'Allow the user to write their own skills in the Context Hub',
	},
	{
		key: 'sqlEditor',
		label: 'SQL editor',
		description: 'Allow the user to write and run SQL on the tables they can access',
	},
	{
		key: 'storyGuestSharing',
		label: 'Guest sharing',
		description: 'Allow the user to share stories by email with people who do not have a nao account',
	},
];

/** Drops the features whose prerequisite is not granted: custom stories without stories grant nothing. */
export function withSatisfiedFeatureDependencies<Feature extends UserGroupFeature>(
	features: readonly Feature[],
): Feature[] {
	const granted = new Set<UserGroupFeature>(features);
	return features.filter((feature) => {
		const requires = USER_GROUP_FEATURE_DEFINITIONS.find((definition) => definition.key === feature)?.requires;
		return requires === undefined || granted.has(requires);
	});
}

export function normalizeUserGroupFeatures(features: readonly string[]): UserGroupFeature[] {
	return [
		...new Set(
			features
				.map((feature) => {
					if (feature === 'stories' || feature === 'story-creation') {
						return 'storyCreation';
					}
					if (feature === 'automations' || feature === 'automation-creation') {
						return 'automationCreation';
					}
					return feature;
				})
				.filter((feature): feature is UserGroupFeature =>
					USER_GROUP_FEATURES.includes(feature as UserGroupFeature),
				),
		),
	];
}

/**
 * Advanced settings are every settings page beyond the user's own account. Only the User role depends
 * on its groups: admins and context admins always see them, viewers never do.
 */
export function canRoleSeeAdvancedSettings(role: UserRole | null | undefined, groupsShowAllSettings: boolean): boolean {
	switch (role) {
		case 'admin':
		case 'context_admin':
			return true;
		case 'user':
			return groupsShowAllSettings;
		default:
			return false;
	}
}

/**
 * Context editors see the advanced File Explorer or the simplified Context Hub. Admins always get the File Explorer;
 * context admins get it when one of their groups grants it, which All Users does unless an admin turns it off.
 */
export function canRoleUseAdvancedContextExplorer(
	role: UserRole | null | undefined,
	groupsGrantAdvancedContextExplorer: boolean,
): boolean {
	switch (role) {
		case 'admin':
			return true;
		case 'context_admin':
			return groupsGrantAdvancedContextExplorer;
		default:
			return false;
	}
}

/**
 * Admins and context admins manage their personal skills in the Context Hub they already have; the User role only when
 * one of its groups grants personal skills, which then opens the Context Hub to them on its skills alone.
 */
export function canRoleManagePersonalSkills(
	role: UserRole | null | undefined,
	groupsGrantPersonalSkills: boolean,
): boolean {
	switch (role) {
		case 'admin':
		case 'context_admin':
			return true;
		case 'user':
			return groupsGrantPersonalSkills;
		default:
			return false;
	}
}

/** An explicit block on any of the user's groups wins over an explicit allow, which wins over the All Users default. */
export function resolveProjectSharingPermission(
	groups: ReadonlyArray<{ isDefault: boolean; projectSharing: ProjectSharingPermission }>,
): boolean {
	const overrides = groups.filter((group) => !group.isDefault).map((group) => group.projectSharing);
	if (overrides.includes('blocked')) {
		return false;
	}
	if (overrides.includes('allowed')) {
		return true;
	}
	return !groups.some((group) => group.isDefault && group.projectSharing === 'blocked');
}

/**
 * All Users' skills come first, then each other group's in name order, without duplicates.
 * The limit applies to the merged list, so the group editor counts All Users' skills against it;
 * a member of several custom groups can still have the last groups' picks skipped once the limit is reached.
 */
export function resolvePreloadedSkills(
	groups: ReadonlyArray<{ isDefault: boolean; name: string; preloadedSkills: readonly string[] }>,
): string[] {
	const orderedGroups = [...groups].sort(
		(left, right) => Number(right.isDefault) - Number(left.isDefault) || left.name.localeCompare(right.name),
	);
	return normalizePreloadedSkills(orderedGroups.flatMap((group) => group.preloadedSkills));
}

export function normalizePreloadedSkills(skillNames: readonly unknown[]): string[] {
	const names = skillNames
		.filter((name): name is string => typeof name === 'string')
		.map((name) => name.trim())
		.filter((name) => name.length > 0);
	return [...new Set(names)].slice(0, MAX_PRELOADED_SKILLS);
}

/**
 * Groups saved before a setting existed keep the previous behavior: All Users shows every settings page and the
 * advanced File Explorer.
 */
export function parseStoredUserGroupConfig(value: unknown, isDefault = false): UserGroupConfig {
	if (Array.isArray(value)) {
		const legacyFeatures = value.filter((feature): feature is string => typeof feature === 'string');
		return {
			features: normalizeUserGroupFeatures(legacyFeatures),
			toolCallDensity: {
				defaultDensity: 'detailed',
				canChange: legacyFeatures.includes('compact-mode'),
			},
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: isDefault,
			preloadedSkills: [],
			advancedContextExplorer: isDefault,
			semanticLayerMode: null,
		};
	}

	if (!isRecord(value) || value.version !== 2) {
		return {
			features: [],
			toolCallDensity: { defaultDensity: 'detailed', canChange: false },
			projectSharing: 'inherit',
			shareTargets: DEFAULT_GROUP_SHARE_TARGETS,
			showAllSettings: isDefault,
			preloadedSkills: [],
			advancedContextExplorer: isDefault,
			semanticLayerMode: null,
		};
	}

	const features = Array.isArray(value.features)
		? value.features.filter((feature): feature is string => typeof feature === 'string')
		: [];
	const policy = isRecord(value.toolCallDensity) ? value.toolCallDensity : {};

	return {
		features: normalizeUserGroupFeatures(features),
		toolCallDensity: {
			defaultDensity: parseToolCallDensity(policy.defaultDensity),
			canChange: policy.canChange === true,
		},
		projectSharing: parseProjectSharingPermission(value.projectSharing),
		shareTargets: normalizeGroupShareTargets(value.shareTargets),
		showAllSettings: typeof value.showAllSettings === 'boolean' ? value.showAllSettings : isDefault,
		preloadedSkills: Array.isArray(value.preloadedSkills) ? normalizePreloadedSkills(value.preloadedSkills) : [],
		advancedContextExplorer:
			typeof value.advancedContextExplorer === 'boolean' ? value.advancedContextExplorer : isDefault,
		semanticLayerMode: parseSemanticLayerMode(value.semanticLayerMode),
	};
}

function parseToolCallDensity(value: unknown): ToolCallDensity {
	return TOOL_CALL_DENSITIES.find((density) => density === value) ?? 'detailed';
}

export function serializeUserGroupConfig(
	features: readonly string[],
	toolCallDensity: ToolCallDensityPolicy,
	projectSharing: ProjectSharingPermission = 'inherit',
	showAllSettings = false,
	preloadedSkills: readonly string[] = [],
	shareTargets: GroupShareTargets = DEFAULT_GROUP_SHARE_TARGETS,
	advancedContextExplorer?: boolean,
	semanticLayerMode: SemanticLayerMode | null = null,
): StoredUserGroupConfig {
	return {
		version: 2,
		features: normalizeUserGroupFeatures(features),
		toolCallDensity: {
			defaultDensity: toolCallDensity.defaultDensity,
			canChange: toolCallDensity.canChange,
		},
		projectSharing: parseProjectSharingPermission(projectSharing),
		shareTargets: normalizeGroupShareTargets(shareTargets),
		showAllSettings,
		preloadedSkills: normalizePreloadedSkills(preloadedSkills),
		...(advancedContextExplorer === undefined ? {} : { advancedContextExplorer }),
		...(semanticLayerMode === null ? {} : { semanticLayerMode }),
	};
}

export function resolveSemanticLayerModeOverride(
	modes: readonly (SemanticLayerMode | null)[],
): SemanticLayerMode | null {
	const explicitModes = modes.filter((mode): mode is SemanticLayerMode => mode !== null);
	if (explicitModes.length === 0) {
		return null;
	}
	if (explicitModes.every((mode) => mode === 'exclusive')) {
		return 'exclusive';
	}
	if (explicitModes.every((mode) => mode === 'disabled')) {
		return 'disabled';
	}
	return 'prioritized';
}

export function normalizeGroupShareTargets(value: unknown): GroupShareTargets {
	if (!isRecord(value)) {
		return DEFAULT_GROUP_SHARE_TARGETS;
	}
	const groupIds = Array.isArray(value.groupIds)
		? value.groupIds.filter((groupId): groupId is string => typeof groupId === 'string' && groupId.length > 0)
		: [];
	return { includeOwnGroup: value.includeOwnGroup !== false, groupIds: [...new Set(groupIds)] };
}

/** The groups a group's members may share with, restricted to the given custom groups. */
export function resolveGroupShareTargetIds(
	group: { id: string; shareTargets: GroupShareTargets },
	customGroupIds: ReadonlySet<string>,
): string[] {
	const targetIds = group.shareTargets.includeOwnGroup
		? [group.id, ...group.shareTargets.groupIds]
		: group.shareTargets.groupIds;
	return targetIds.filter((groupId) => customGroupIds.has(groupId));
}

function parseProjectSharingPermission(value: unknown): ProjectSharingPermission {
	return PROJECT_SHARING_PERMISSIONS.includes(value as ProjectSharingPermission)
		? (value as ProjectSharingPermission)
		: 'inherit';
}

function parseSemanticLayerMode(value: unknown): SemanticLayerMode | null {
	return SEMANTIC_LAYER_MODES.includes(value as SemanticLayerMode) ? (value as SemanticLayerMode) : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
