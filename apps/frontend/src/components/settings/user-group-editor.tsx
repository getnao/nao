import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import {
	DEFAULT_GROUP_SHARE_TARGETS,
	DEFAULT_TOOL_CALL_DENSITY_POLICY,
	EMPTY_DATABASE_CONTEXT_ACCESS,
	EMPTY_DOCS_CONTEXT_ACCESS,
	EMPTY_FILES_CONTEXT_ACCESS,
	EMPTY_MCP_ACCESS,
	EMPTY_PROJECT_COLUMN_SECURITY,
	EMPTY_PROJECT_ROW_SECURITY,
	EMPTY_SKILLS_ACCESS,
	EMPTY_USER_GROUP_COLUMN_POLICIES,
	EMPTY_USER_GROUP_ROW_POLICIES,
	EMPTY_USER_GROUP_SSO_MAPPINGS,
	extractConditionalGroupContent,
	filterProjectRowSecurityByDatabaseContext,
	filterUserGroupColumnPoliciesByDatabaseContext,
	filterUserGroupRowPoliciesByDatabaseContext,
	normalizeDatabaseContextAccess,
	normalizeFileTreeAccess,
	normalizeMcpAccess,
	normalizeSkillsAccess,
	normalizeUserGroupColumnPolicies,
	normalizeUserGroupRowPolicies,
	normalizeUserGroupSsoMappings,
	resolveSemanticLayerModeOverride,
	USER_GROUP_FEATURE_DEFINITIONS,
	withSatisfiedFeatureDependencies,
} from '@nao/shared';
import { DEFAULT_MEMBER_BUDGET_PERIOD } from '@nao/shared/member-budget';
import { DEFAULT_SEMANTIC_LAYER_MODE, SEMANTIC_LAYER_MODES, USER_ROLE_LABELS, USER_ROLES } from '@nao/shared/types';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, Lock } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { LlmModelIdsByConfig, SemanticLayerMode, ToolCallDensity, UserRole } from '@nao/shared/types';
import type {
	DatabaseContextAccess,
	DocsContextAccess,
	FilesContextAccess,
	FileTreeAccess,
	GroupShareTargets,
	McpAccess,
	ProjectSharingPermission,
	SkillsAccess,
	UserGroupFeatureDefinition,
	UserGroupColumnPolicies,
	UserGroupRowPolicies,
	UserGroupSsoMappings,
} from '@nao/shared';

import type { UserGroupLlmAccessValue } from '@/components/settings/user-group-llm-access';
import type { TabBarItem } from '@/components/ui/tab-bar';
import type { ShareTargetGroupOption } from '@/components/settings/user-group-project-sharing';
import { ToolCallDensitySlider } from '@/components/settings/tool-call-density-slider';
import { UserGroupAdvancedSettings } from '@/components/settings/user-group-advanced-settings';
import { UserGroupBudget } from '@/components/settings/user-group-budget';
import { listGroupTeamFolderIds, UserGroupFolders } from '@/components/settings/user-group-folders';
import { UserGroupDataAccess } from '@/components/settings/user-group-context-access';
import { UserGroupFeatureCard } from '@/components/settings/user-group-feature-card';
import { UserGroupLlmAccess } from '@/components/settings/user-group-llm-access';
import { UserGroupMcpAccess } from '@/components/settings/user-group-mcp-access';
import { UserGroupProjectSharing } from '@/components/settings/user-group-project-sharing';
import { areUserGroupRowPolicyDraftsValid } from '@/components/settings/user-group-row-security';
import { UserGroupSkills } from '@/components/settings/user-group-skills';
import { UserGroupSsoMapping } from '@/components/settings/user-group-sso-mapping';
import { UserGroupSwitchRow } from '@/components/settings/user-group-switch-row';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { SettingsControlRow } from '@/components/ui/settings-toggle-row';
import { TabBar, TabPanel } from '@/components/ui/tab-bar';
import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { useLicenseFeatures } from '@/hooks/use-license';
import { useOfferedUserGroupFeatures } from '@/hooks/use-offered-user-group-features';
import {
	isSemanticLayerMode,
	SEMANTIC_LAYER_MODE_CAPABILITIES,
	SEMANTIC_LAYER_MODE_DETAILS,
} from '@/lib/semantic-layer';
import { invalidateStoriesCaches } from '@/lib/stories-cache';
import { trpc } from '@/main';

type UserGroupFeature = (typeof USER_GROUP_FEATURE_DEFINITIONS)[number]['key'];

interface ToolCallDensityPolicy {
	defaultDensity: ToolCallDensity;
	canChange: boolean;
}

interface ProjectWideShareRevocation {
	chatCount: number;
	storyCount: number;
	automationCount: number;
}

export interface UserGroupEditorGroup {
	id: string;
	name: string;
	isDefault: boolean;
	isLocked?: false;
	featureGrants: UserGroupFeature[];
	toolCallDensityPolicy: ToolCallDensityPolicy;
	projectSharing: ProjectSharingPermission;
	shareTargets?: GroupShareTargets;
	showAllSettings: boolean;
	advancedContextExplorer: boolean;
	preloadedSkills: string[];
	databaseAccess: DatabaseContextAccess;
	docsAccess: DocsContextAccess;
	filesAccess: FilesContextAccess;
	mcpAccess: McpAccess;
	skillsAccess: SkillsAccess;
	ssoMappings: UserGroupSsoMappings;
	llmConfigIds: string[];
	llmModelIdsByConfig: LlmModelIdsByConfig;
	columnPolicies?: UserGroupColumnPolicies;
	rowPolicies?: UserGroupRowPolicies;
	semanticLayerMode: SemanticLayerMode | null;
}

export type UserGroupEditorTab =
	| 'features'
	| 'llm-access'
	| 'context'
	| 'mcp'
	| 'skills'
	| 'folders'
	| 'budget'
	| 'advanced'
	| 'sso';

const LOCAL_SETTINGS_TABS: UserGroupEditorTab[] = ['llm-access', 'folders', 'budget'];

export function resolveUserGroupEditorTab(value: unknown): UserGroupEditorTab {
	if (value === 'security') {
		return 'context';
	}
	return value === 'features' ||
		value === 'llm-access' ||
		value === 'context' ||
		value === 'mcp' ||
		value === 'skills' ||
		value === 'folders' ||
		value === 'budget' ||
		value === 'advanced' ||
		value === 'sso'
		? value
		: 'features';
}

interface UserGroupEditorProps {
	group: UserGroupEditorGroup | 'new';
	readOnly?: boolean;
	activeTab: UserGroupEditorTab;
	onTabChange: (tab: UserGroupEditorTab) => void;
	onCancelNew: () => void;
	onCreated: (group: UserGroupEditorGroup) => void;
	onDeleted: (groupId: string) => void;
}

const defaultTabs: TabBarItem<UserGroupEditorTab>[] = [
	{ id: 'features', label: 'Features' },
	{ id: 'llm-access', label: 'LLM Access' },
	{ id: 'context', label: 'Data access' },
	{ id: 'mcp', label: 'MCP' },
	{ id: 'skills', label: 'Skills' },
	{ id: 'folders', label: 'Folders' },
	{ id: 'budget', label: 'Budget' },
	{ id: 'advanced', label: 'Advanced settings' },
];

const defaultProjectRoleOptions: readonly UserRole[] = [...USER_ROLES.filter((role) => role !== 'admin'), 'admin'];

export function UserGroupEditor({
	group,
	readOnly = false,
	activeTab,
	onTabChange,
	onCancelNew,
	onCreated,
	onDeleted,
}: UserGroupEditorProps) {
	const { t: translateSettingsText } = useLocale();
	const { locale, t } = useLocale();
	const queryClient = useQueryClient();
	const existingGroup = group === 'new' ? null : group;
	const existingRowPolicies = useMemo(
		() =>
			existingGroup
				? filterUserGroupRowPoliciesByDatabaseContext(
						existingGroup.rowPolicies ?? EMPTY_USER_GROUP_ROW_POLICIES,
						existingGroup.databaseAccess,
					)
				: EMPTY_USER_GROUP_ROW_POLICIES,
		[existingGroup],
	);
	const existingColumnPolicies = useMemo(
		() =>
			existingGroup
				? filterUserGroupColumnPoliciesByDatabaseContext(
						existingGroup.columnPolicies ?? EMPTY_USER_GROUP_COLUMN_POLICIES,
						existingGroup.databaseAccess,
					)
				: EMPTY_USER_GROUP_COLUMN_POLICIES,
		[existingGroup],
	);
	const editorGroup = useMemo(
		() =>
			existingGroup
				? { ...existingGroup, columnPolicies: existingColumnPolicies, rowPolicies: existingRowPolicies }
				: null,
		[existingColumnPolicies, existingGroup, existingRowPolicies],
	);
	const [name, setName] = useState(existingGroup?.name ?? '');
	const [featureGrants, setFeatureGrants] = useState<UserGroupFeature[]>(existingGroup?.featureGrants ?? []);
	const [toolCallDensityPolicy, setToolCallDensityPolicy] = useState<ToolCallDensityPolicy>(
		existingGroup?.toolCallDensityPolicy ?? DEFAULT_TOOL_CALL_DENSITY_POLICY,
	);
	const [showAllSettings, setShowAllSettings] = useState(existingGroup?.showAllSettings ?? false);
	const [advancedContextExplorer, setAdvancedContextExplorer] = useState(
		existingGroup?.advancedContextExplorer ?? false,
	);
	const [databaseAccess, setDatabaseAccess] = useState<DatabaseContextAccess>(
		existingGroup?.databaseAccess ?? EMPTY_DATABASE_CONTEXT_ACCESS,
	);
	const [docsAccess, setDocsAccess] = useState<DocsContextAccess>(
		existingGroup?.docsAccess ?? EMPTY_DOCS_CONTEXT_ACCESS,
	);
	const [filesAccess, setFilesAccess] = useState<FilesContextAccess>(
		existingGroup?.filesAccess ?? EMPTY_FILES_CONTEXT_ACCESS,
	);
	const [mcpAccess, setMcpAccess] = useState<McpAccess>(existingGroup?.mcpAccess ?? EMPTY_MCP_ACCESS);
	const [ssoMappings, setSsoMappings] = useState<UserGroupSsoMappings>(
		existingGroup?.ssoMappings ?? EMPTY_USER_GROUP_SSO_MAPPINGS,
	);
	const [llmConfigIds, setLlmConfigIds] = useState<string[]>(existingGroup?.llmConfigIds ?? []);
	const [llmModelIdsByConfig, setLlmModelIdsByConfig] = useState<LlmModelIdsByConfig>(
		existingGroup?.llmModelIdsByConfig ?? {},
	);
	const [llmAccessSaveStatus, setLlmAccessSaveStatus] = useState<'idle' | 'saving' | 'saved'>('idle');
	const latestLlmAccessRef = useRef({
		groupId: existingGroup?.id ?? null,
		access: {
			llmConfigIds: existingGroup?.llmConfigIds ?? [],
			llmModelIdsByConfig: existingGroup?.llmModelIdsByConfig ?? {},
		},
	});
	const lastSavedLlmAccessRef = useRef(latestLlmAccessRef.current);
	const llmAccessSaveQueueRef = useRef(Promise.resolve());
	const pendingLlmAccessSaveCountRef = useRef(0);
	const latestLlmAccessSaveFailedRef = useRef(false);
	const llmAccessSavedTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
	const [rowPolicies, setRowPolicies] = useState<UserGroupRowPolicies>(existingRowPolicies);
	const [columnPolicies, setColumnPolicies] = useState<UserGroupColumnPolicies>(existingColumnPolicies);
	const [projectSharing, setProjectSharing] = useState<ProjectSharingPermission>(
		existingGroup?.projectSharing ?? 'inherit',
	);
	const [shareTargets, setShareTargets] = useState<GroupShareTargets>(
		existingGroup?.shareTargets ?? DEFAULT_GROUP_SHARE_TARGETS,
	);
	const [preloadedSkills, setPreloadedSkills] = useState<string[]>(existingGroup?.preloadedSkills ?? []);
	const [skillsAccess, setSkillsAccess] = useState<SkillsAccess>(existingGroup?.skillsAccess ?? EMPTY_SKILLS_ACCESS);
	const [semanticLayerMode, setSemanticLayerMode] = useState<SemanticLayerMode | null>(
		existingGroup?.semanticLayerMode ?? null,
	);
	const [shareRevocation, setShareRevocation] = useState<ProjectWideShareRevocation | null>(null);
	const [isShareRevocationOpen, setIsShareRevocationOpen] = useState(false);
	const [isRevokingShares, setIsRevokingShares] = useState(false);
	const [formError, setFormError] = useState<string | null>(null);
	const [showRowPolicyValidationErrors, setShowRowPolicyValidationErrors] = useState(false);
	const [confirmDelete, setConfirmDelete] = useState(false);
	const previousGroupRef = useRef(editorGroup);
	const createGroup = useMutation(trpc.userGroup.create.mutationOptions());
	const updateGroup = useMutation(trpc.userGroup.update.mutationOptions());
	const updateLocalSettings = useMutation(trpc.userGroup.updateLocalSettings.mutationOptions());
	const { mutateAsync: updateLlmAccess } = useMutation(trpc.userGroup.updateLlmAccess.mutationOptions());
	const deleteGroup = useMutation(trpc.userGroup.delete.mutationOptions());
	const licenseFeatures = useLicenseFeatures();
	const hasSso = licenseFeatures.data?.sso === true;
	const hasRowLevelSecurity = licenseFeatures.data?.['row-level-security'] === true;
	const hasMemberBudget = licenseFeatures.data?.['user-budget'] === true;
	const hasUserGroupsLicense = licenseFeatures.data?.['user-groups'] === true;
	const memberBudgetTabUnavailable = !licenseFeatures.isLoading && !hasMemberBudget;
	const memberBudgetOverview = useQuery({
		...trpc.memberBudget.getOverview.queryOptions(),
		enabled: hasMemberBudget,
	});
	const userGroupOverview = useQuery(trpc.userGroup.overview.queryOptions());
	const agentSettings = useQuery(trpc.project.getAgentSettings.queryOptions());
	const groupBudgetMembers = useMemo(
		() => buildGroupBudgetMembers(memberBudgetOverview.data?.members ?? [], userGroupOverview.data),
		[memberBudgetOverview.data?.members, userGroupOverview.data],
	);
	const savedGroupBudgetUsd = hasMemberBudget
		? resolveSavedGroupBudget(existingGroup, memberBudgetOverview.data)
		: null;
	const [groupBudgetUsd, setGroupBudgetUsd] = useState<number | null>(savedGroupBudgetUsd);
	const hasGroupBudgetChanges = hasMemberBudget && groupBudgetUsd !== savedGroupBudgetUsd;
	const savedGroupSharedBudgetUsd = hasMemberBudget
		? resolveSavedGroupSharedBudget(existingGroup, memberBudgetOverview.data)
		: null;
	const [groupSharedBudgetUsd, setGroupSharedBudgetUsd] = useState<number | null>(savedGroupSharedBudgetUsd);
	const hasGroupSharedBudgetChanges = hasMemberBudget && groupSharedBudgetUsd !== savedGroupSharedBudgetUsd;
	const storyFolderTree = useQuery(trpc.storyFolder.listTree.queryOptions());
	const savedStoryFolderIds = useMemo(
		() => (existingGroup ? listGroupTeamFolderIds(storyFolderTree.data ?? [], existingGroup.id) : []),
		[existingGroup, storyFolderTree.data],
	);
	const [editedStoryFolderIds, setEditedStoryFolderIds] = useState<string[] | null>(null);
	const storyFolderIds = editedStoryFolderIds ?? savedStoryFolderIds;
	const hasStoryFolderChanges =
		editedStoryFolderIds !== null && !haveSameItems(editedStoryFolderIds, savedStoryFolderIds);
	const defaultGroup = userGroupOverview.data?.groups.find((candidate) => candidate.isDefault);
	const allUsersGroup = defaultGroup && !defaultGroup.isLocked ? defaultGroup : null;
	const columnSecurity = useQuery(trpc.userGroup.columnSecurity.queryOptions());
	const columnSecurityState = columnSecurity.isLoading ? 'loading' : columnSecurity.isError ? 'error' : 'ready';
	const columnSecurityRegistry =
		columnSecurity.data && Array.isArray(columnSecurity.data.tables)
			? columnSecurity.data
			: EMPTY_PROJECT_COLUMN_SECURITY;
	const allUsersFeatureGrantsState =
		existingGroup?.isDefault || allUsersGroup ? 'ready' : userGroupOverview.isLoading ? 'loading' : 'error';
	const rowSecurity = useQuery(trpc.userGroup.rowSecurity.queryOptions());
	const rowSecurityState = rowSecurity.isLoading ? 'loading' : rowSecurity.isError ? 'error' : 'ready';
	const rowSecurityRegistry =
		rowSecurity.data && Array.isArray(rowSecurity.data.tables) ? rowSecurity.data : EMPTY_PROJECT_ROW_SECURITY;
	const accessibleRowSecurityRegistry = filterProjectRowSecurityByDatabaseContext(
		rowSecurityRegistry,
		databaseAccess,
	);
	const needsRowSecurityMetadata =
		hasRowLevelSecurity && rowPolicies.policies.some((policy) => policy.access === 'predicate');
	const needsColumnSecurityMetadata = hasRowLevelSecurity && columnPolicies.policies.length > 0;
	const oidcConfig = useQuery({
		...trpc.authConfig.oidc.getConfig.queryOptions(),
		enabled: hasSso,
	});
	const microsoftConfig = useQuery({
		...trpc.authConfig.microsoft.isSetup.queryOptions(),
		enabled: hasSso,
	});
	const effectiveOidcEnvMappings = useQuery({
		...trpc.userGroup.effectiveOidcEnvMappings.queryOptions(),
		enabled: hasSso && existingGroup !== null,
	});
	const effectiveMicrosoftEnvMappings = useQuery({
		...trpc.userGroup.effectiveMicrosoftEnvMappings.queryOptions(),
		enabled: hasSso && existingGroup !== null,
	});
	const ssoLicenseState = licenseFeatures.isLoading
		? 'loading'
		: licenseFeatures.isError
			? 'error'
			: hasSso
				? 'ready'
				: 'unavailable';
	const oidcConfigurationState = resolveSsoConfigurationState(
		ssoLicenseState,
		oidcConfig,
		oidcConfig.data !== null && oidcConfig.data !== undefined,
	);
	const microsoftConfigurationState = resolveSsoConfigurationState(
		ssoLicenseState,
		microsoftConfig,
		microsoftConfig.data === true,
	);
	const hasStoredOidcMappings = ssoMappings.providers.oidc.length > 0;
	const hasStoredMicrosoftMappings = ssoMappings.providers.microsoft.length > 0;
	const oidcEnvMappingsState =
		existingGroup === null || effectiveOidcEnvMappings.isSuccess
			? 'ready'
			: effectiveOidcEnvMappings.isError
				? 'error'
				: 'loading';
	const microsoftEnvMappingsState =
		existingGroup === null || effectiveMicrosoftEnvMappings.isSuccess
			? 'ready'
			: effectiveMicrosoftEnvMappings.isError
				? 'error'
				: 'loading';
	const hasConfiguredSsoProvider = oidcConfigurationState === 'ready' || microsoftConfigurationState === 'ready';
	const isSsoConfigLoading =
		ssoLicenseState === 'loading' ||
		oidcConfigurationState === 'loading' ||
		microsoftConfigurationState === 'loading';
	const hasSsoTab = hasConfiguredSsoProvider;
	const groupAccessTabsUnavailable = !licenseFeatures.isLoading && !hasRowLevelSecurity;
	const lockedTabs = new Set<UserGroupEditorTab>([
		...(memberBudgetTabUnavailable ? (['budget'] as const) : []),
		...(groupAccessTabsUnavailable ? (['mcp', 'folders'] as const) : []),
		...(!licenseFeatures.isLoading && !hasUserGroupsLicense ? (['llm-access'] as const) : []),
	]);
	const groupTabs = existingGroup?.isDefault ? defaultTabs.filter((tab) => tab.id !== 'folders') : defaultTabs;
	const tabs = (hasSsoTab ? [...groupTabs, { id: 'sso' as const, label: 'SSO' }] : groupTabs).map((tab) =>
		lockedTabs.has(tab.id) ? { ...tab, label: <LockedTabLabel label={tab.label} /> } : tab,
	);
	const hasProjectSharingChanges = existingGroup !== null && projectSharing !== existingGroup.projectSharing;
	const hasUnsavedChanges =
		editorGroup === null ||
		hasGroupBudgetChanges ||
		hasGroupSharedBudgetChanges ||
		hasStoryFolderChanges ||
		hasUserGroupEditorChanges(editorGroup, {
			name,
			featureGrants,
			toolCallDensityPolicy,
			projectSharing,
			shareTargets,
			showAllSettings,
			advancedContextExplorer,
			preloadedSkills,
			databaseAccess,
			docsAccess,
			filesAccess,
			mcpAccess,
			skillsAccess,
			ssoMappings,
			llmConfigIds: existingGroup?.llmConfigIds ?? llmConfigIds,
			llmModelIdsByConfig: existingGroup?.llmModelIdsByConfig ?? llmModelIdsByConfig,
			columnPolicies,
			rowPolicies,
			semanticLayerMode,
		});

	const resetForm = useCallback(() => {
		setName(existingGroup?.name ?? '');
		setFeatureGrants(existingGroup?.featureGrants ?? []);
		setToolCallDensityPolicy(existingGroup?.toolCallDensityPolicy ?? DEFAULT_TOOL_CALL_DENSITY_POLICY);
		setProjectSharing(existingGroup?.projectSharing ?? 'inherit');
		setShareTargets(existingGroup?.shareTargets ?? DEFAULT_GROUP_SHARE_TARGETS);
		setShowAllSettings(existingGroup?.showAllSettings ?? false);
		setAdvancedContextExplorer(existingGroup?.advancedContextExplorer ?? false);
		setPreloadedSkills(existingGroup?.preloadedSkills ?? []);
		setDatabaseAccess(existingGroup?.databaseAccess ?? EMPTY_DATABASE_CONTEXT_ACCESS);
		setDocsAccess(existingGroup?.docsAccess ?? EMPTY_DOCS_CONTEXT_ACCESS);
		setFilesAccess(existingGroup?.filesAccess ?? EMPTY_FILES_CONTEXT_ACCESS);
		setMcpAccess(existingGroup?.mcpAccess ?? EMPTY_MCP_ACCESS);
		setSkillsAccess(existingGroup?.skillsAccess ?? EMPTY_SKILLS_ACCESS);
		setSsoMappings(existingGroup?.ssoMappings ?? EMPTY_USER_GROUP_SSO_MAPPINGS);
		setLlmConfigIds(existingGroup?.llmConfigIds ?? []);
		setLlmModelIdsByConfig(existingGroup?.llmModelIdsByConfig ?? {});
		const savedLlmAccess = {
			groupId: existingGroup?.id ?? null,
			access: {
				llmConfigIds: existingGroup?.llmConfigIds ?? [],
				llmModelIdsByConfig: existingGroup?.llmModelIdsByConfig ?? {},
			},
		};
		latestLlmAccessRef.current = savedLlmAccess;
		lastSavedLlmAccessRef.current = savedLlmAccess;
		setColumnPolicies(existingColumnPolicies);
		setRowPolicies(existingRowPolicies);
		setSemanticLayerMode(existingGroup?.semanticLayerMode ?? null);
		setFormError(null);
		setShowRowPolicyValidationErrors(false);
		setConfirmDelete(false);
	}, [existingColumnPolicies, existingGroup, existingRowPolicies]);

	useEffect(() => {
		const previousGroup = previousGroupRef.current;
		previousGroupRef.current = editorGroup;
		const switchedGroups = previousGroup?.id !== editorGroup?.id;
		const previousGroupWasClean =
			previousGroup !== null &&
			!hasUserGroupEditorChanges(previousGroup, {
				name,
				featureGrants,
				toolCallDensityPolicy,
				projectSharing,
				shareTargets,
				showAllSettings,
				advancedContextExplorer,
				preloadedSkills,
				databaseAccess,
				docsAccess,
				filesAccess,
				mcpAccess,
				skillsAccess,
				ssoMappings,
				llmConfigIds,
				llmModelIdsByConfig,
				columnPolicies,
				rowPolicies,
				semanticLayerMode,
			});

		if (switchedGroups || previousGroupWasClean) {
			resetForm();
		}
	}, [
		advancedContextExplorer,
		databaseAccess,
		columnPolicies,
		docsAccess,
		editorGroup,
		featureGrants,
		filesAccess,
		mcpAccess,
		llmConfigIds,
		llmModelIdsByConfig,
		name,
		preloadedSkills,
		projectSharing,
		resetForm,
		rowPolicies,
		semanticLayerMode,
		shareTargets,
		showAllSettings,
		skillsAccess,
		ssoMappings,
		toolCallDensityPolicy,
	]);

	useEffect(() => {
		setGroupBudgetUsd(savedGroupBudgetUsd);
	}, [existingGroup?.id, savedGroupBudgetUsd]);

	useEffect(() => {
		setGroupSharedBudgetUsd(savedGroupSharedBudgetUsd);
	}, [existingGroup?.id, savedGroupSharedBudgetUsd]);

	useEffect(() => {
		if (llmAccessSavedTimerRef.current) {
			clearTimeout(llmAccessSavedTimerRef.current);
			llmAccessSavedTimerRef.current = null;
		}
		setLlmAccessSaveStatus('idle');
	}, [existingGroup?.id]);

	useEffect(
		() => () => {
			if (llmAccessSavedTimerRef.current) {
				clearTimeout(llmAccessSavedTimerRef.current);
			}
		},
		[],
	);

	useEffect(() => {
		setEditedStoryFolderIds(null);
	}, [existingGroup?.id]);

	useEffect(() => {
		if (activeTab === 'sso' && !isSsoConfigLoading && !hasSsoTab) {
			onTabChange('features');
		}
	}, [activeTab, hasSsoTab, isSsoConfigLoading, onTabChange]);

	const handleDatabaseAccessChange = (nextAccess: DatabaseContextAccess) => {
		const normalizedAccess = normalizeDatabaseContextAccess(nextAccess);
		setDatabaseAccess(normalizedAccess);
		setColumnPolicies((current) => filterUserGroupColumnPoliciesByDatabaseContext(current, normalizedAccess));
		setRowPolicies((current) => filterUserGroupRowPoliciesByDatabaseContext(current, normalizedAccess));
	};

	const handleSkillsChange = (change: { skillsAccess: SkillsAccess; preloadedSkills: string[] }) => {
		setSkillsAccess(change.skillsAccess);
		setPreloadedSkills(change.preloadedSkills);
	};

	const handleLlmAccessChange = useCallback(
		(nextAccess: UserGroupLlmAccessValue) => {
			setLlmConfigIds(nextAccess.llmConfigIds);
			setLlmModelIdsByConfig(nextAccess.llmModelIdsByConfig);
			latestLlmAccessRef.current = { groupId: existingGroup?.id ?? null, access: nextAccess };
			if (!existingGroup || !hasUserGroupsLicense) {
				return;
			}
			setFormError(null);
			if (llmAccessSavedTimerRef.current) {
				clearTimeout(llmAccessSavedTimerRef.current);
				llmAccessSavedTimerRef.current = null;
			}
			latestLlmAccessSaveFailedRef.current = false;
			const groupId = existingGroup.id;
			pendingLlmAccessSaveCountRef.current += 1;
			setLlmAccessSaveStatus('saving');
			llmAccessSaveQueueRef.current = llmAccessSaveQueueRef.current.then(async () => {
				try {
					await updateLlmAccess({ groupId, ...nextAccess });
					if (latestLlmAccessRef.current.groupId === groupId) {
						lastSavedLlmAccessRef.current = { groupId, access: nextAccess };
						if (latestLlmAccessRef.current.access === nextAccess) {
							latestLlmAccessSaveFailedRef.current = false;
						}
					}
				} catch (error) {
					const latestAccess = latestLlmAccessRef.current;
					if (latestAccess.groupId === groupId && latestAccess.access === nextAccess) {
						const lastSavedAccess = lastSavedLlmAccessRef.current;
						if (lastSavedAccess.groupId === groupId) {
							setLlmConfigIds(lastSavedAccess.access.llmConfigIds);
							setLlmModelIdsByConfig(lastSavedAccess.access.llmModelIdsByConfig);
							latestLlmAccessRef.current = lastSavedAccess;
						}
						latestLlmAccessSaveFailedRef.current = true;
						setFormError(error instanceof Error ? error.message : 'Failed to save LLM access.');
					}
				} finally {
					pendingLlmAccessSaveCountRef.current -= 1;
					if (pendingLlmAccessSaveCountRef.current === 0) {
						if (latestLlmAccessSaveFailedRef.current) {
							setLlmAccessSaveStatus('idle');
						} else {
							setLlmAccessSaveStatus('saved');
							llmAccessSavedTimerRef.current = setTimeout(() => {
								setLlmAccessSaveStatus('idle');
								llmAccessSavedTimerRef.current = null;
							}, 2_000);
						}
						await invalidateUserGroupQueries(queryClient).catch(() => undefined);
					}
				}
			});
		},
		[existingGroup, hasUserGroupsLicense, queryClient, updateLlmAccess],
	);

	const handleSave = async () => {
		setFormError(null);
		if (readOnly) {
			await saveGroup();
			return;
		}
		if (needsColumnSecurityMetadata && columnSecurityState !== 'ready') {
			onTabChange('context');
			return;
		}
		if (needsRowSecurityMetadata && rowSecurityState !== 'ready') {
			onTabChange('context');
			return;
		}
		if (hasRowLevelSecurity && !areUserGroupRowPolicyDraftsValid(accessibleRowSecurityRegistry, rowPolicies)) {
			setShowRowPolicyValidationErrors(true);
			onTabChange('context');
			return;
		}
		if (existingGroup && hasProjectSharingChanges) {
			try {
				const revocation = await queryClient.fetchQuery({
					...trpc.userGroup.previewProjectSharingRevocation.queryOptions({
						groupId: existingGroup.id,
						projectSharing,
					}),
					staleTime: 0,
				});
				if (revocation.chatCount + revocation.storyCount + revocation.automationCount > 0) {
					setShareRevocation(revocation);
					setIsShareRevocationOpen(true);
					return;
				}
			} catch (error) {
				setFormError(error instanceof Error ? error.message : 'Failed to save the group.');
				return;
			}
		}
		await saveGroup();
	};

	const saveGroup = async (): Promise<boolean> => {
		const budgetInput = {
			...(hasGroupBudgetChanges ? { budgetLimitUsd: groupBudgetUsd } : {}),
			...(hasGroupSharedBudgetChanges ? { sharedBudgetLimitUsd: groupSharedBudgetUsd } : {}),
		};
		const storyFolderInput = hasStoryFolderChanges ? { storyFolderIds } : {};
		try {
			if (readOnly && existingGroup) {
				await updateLocalSettings.mutateAsync({
					groupId: existingGroup.id,
					...budgetInput,
					...storyFolderInput,
				});
				await invalidateUserGroupQueries(queryClient);
			} else if (existingGroup) {
				await updateGroup.mutateAsync({
					groupId: existingGroup.id,
					...(existingGroup.isDefault ? {} : { name }),
					featureGrants,
					toolCallDensityPolicy,
					projectSharing,
					shareTargets,
					showAllSettings,
					advancedContextExplorer,
					preloadedSkills,
					databaseAccess,
					docsAccess,
					filesAccess,
					mcpAccess,
					skillsAccess,
					ssoMappings,
					...(hasRowLevelSecurity ? { columnPolicies } : {}),
					semanticLayerMode,
					...(hasRowLevelSecurity ? { rowPolicies } : {}),
					...budgetInput,
					...storyFolderInput,
				});
				await invalidateUserGroupQueries(queryClient);
			} else {
				const createdGroup = await createGroup.mutateAsync({
					name,
					featureGrants,
					toolCallDensityPolicy,
					projectSharing,
					shareTargets,
					showAllSettings,
					advancedContextExplorer,
					preloadedSkills,
					databaseAccess,
					docsAccess,
					filesAccess,
					mcpAccess,
					skillsAccess,
					ssoMappings,
					...(hasUserGroupsLicense ? { llmConfigIds, llmModelIdsByConfig } : {}),
					...(hasRowLevelSecurity ? { columnPolicies } : {}),
					semanticLayerMode,
					...(hasRowLevelSecurity ? { rowPolicies } : {}),
					...budgetInput,
					...storyFolderInput,
				});
				await invalidateUserGroupQueries(queryClient);
				onCreated(createdGroup);
			}
			if (hasStoryFolderChanges) {
				await queryClient.invalidateQueries({ queryKey: trpc.storyFolder.listTree.queryKey() });
				setEditedStoryFolderIds(null);
				invalidateStoriesCaches(queryClient);
			}
			setShowRowPolicyValidationErrors(false);
			return true;
		} catch (error) {
			setFormError(error instanceof Error ? error.message : 'Failed to save the group.');
			return false;
		}
	};

	const handleConfirmShareRevocation = async () => {
		setIsRevokingShares(true);
		const saved = await saveGroup();
		if (saved) {
			await invalidateShareQueries(queryClient);
		}
		setIsRevokingShares(false);
		setIsShareRevocationOpen(false);
	};

	const handleDelete = async () => {
		if (!existingGroup || existingGroup.isDefault) {
			return;
		}
		try {
			await deleteGroup.mutateAsync({ groupId: existingGroup.id });
			await invalidateUserGroupQueries(queryClient);
			setConfirmDelete(false);
			onDeleted(existingGroup.id);
		} catch (error) {
			setConfirmDelete(false);
			setFormError(error instanceof Error ? error.message : 'Failed to delete the group.');
		}
	};

	const handleCancel = () => {
		if (group === 'new') {
			setShowRowPolicyValidationErrors(false);
			onCancelNew();
			return;
		}
		resetForm();
		setGroupBudgetUsd(savedGroupBudgetUsd);
		setGroupSharedBudgetUsd(savedGroupSharedBudgetUsd);
		setEditedStoryFolderIds(null);
	};
	const retrySsoConfiguration = (configuration: { refetch: () => unknown }) =>
		void (ssoLicenseState === 'error' ? licenseFeatures.refetch() : configuration.refetch());

	return (
		<>
			<div className='flex min-w-0 flex-1 flex-col gap-6'>
				<div className='flex max-w-xl flex-col gap-2'>
					<label htmlFor='user-group-name' className='text-sm font-medium'><LocalizedText text={"Group name"} /></label>
					<Input
						id='user-group-name'
						value={name}
						onChange={(event) => setName(event.target.value)}
						disabled={readOnly || existingGroup?.isDefault}
						required
						maxLength={80}
					/>
				</div>
				<div>
					<TabBar
						tabs={tabs}
						activeTab={activeTab}
						onTabChange={onTabChange}
						idBase='user-group-editor'
						className='overflow-x-auto overflow-y-hidden border-b'
					/>
					<fieldset disabled={readOnly && !LOCAL_SETTINGS_TABS.includes(activeTab)} className='contents'>
						<TabPanel idBase='user-group-editor' tabId={activeTab} className='pt-5'>
							{activeTab === 'features' && (
								<UserGroupFeatures
									featureGrants={featureGrants}
									onFeatureGrantsChange={setFeatureGrants}
									isDefaultGroup={existingGroup?.isDefault === true}
									allUsersFeatureGrants={allUsersGroup?.featureGrants ?? []}
									allUsersFeatureGrantsState={allUsersFeatureGrantsState}
									onRetryAllUsersFeatureGrants={() => void userGroupOverview.refetch()}
									defaultAllowsProjectSharing={isProjectSharingAllowedByDefault(
										userGroupOverview.data?.groups,
									)}
									projectSharing={projectSharing}
									onProjectSharingChange={setProjectSharing}
									groupName={name}
									shareTargets={shareTargets}
									shareTargetGroups={listShareTargetGroups(
										userGroupOverview.data?.groups,
										existingGroup?.id,
									)}
									onShareTargetsChange={setShareTargets}
									toolCallDensityPolicy={toolCallDensityPolicy}
									onToolCallDensityPolicyChange={setToolCallDensityPolicy}
								/>
							)}
							{activeTab === 'llm-access' && (
								<UserGroupLlmAccess
									llmConfigIds={llmConfigIds}
									llmModelIdsByConfig={llmModelIdsByConfig}
									inheritedLlmConfigIds={
										existingGroup?.isDefault
											? []
											: (userGroupOverview.data?.groups.flatMap((candidateGroup) =>
													candidateGroup.isDefault && 'llmConfigIds' in candidateGroup
														? candidateGroup.llmConfigIds
														: [],
												) ?? [])
									}
									inheritedLlmModelIdsByConfig={
										existingGroup?.isDefault ||
										!allUsersGroup ||
										!('llmModelIdsByConfig' in allUsersGroup)
											? {}
											: allUsersGroup.llmModelIdsByConfig
									}
									allUsersGroupId={existingGroup?.isDefault ? undefined : allUsersGroup?.id}
									isLicensed={hasUserGroupsLicense}
									autoSave={existingGroup !== null}
									saveStatus={llmAccessSaveStatus}
									onChange={handleLlmAccessChange}
								/>
							)}
							{activeTab === 'context' && (
								<div className='flex flex-col gap-5'>
									<UserGroupSemanticLayerMode
										value={semanticLayerMode}
										projectMode={
											agentSettings.data?.semanticLayer?.mode ?? DEFAULT_SEMANTIC_LAYER_MODE
										}
										allUsersMode={allUsersGroup?.semanticLayerMode ?? null}
										isDefaultGroup={existingGroup?.isDefault === true}
										isConfigured={agentSettings.data?.capabilities?.semanticLayer === true}
										disabled={
											agentSettings.isLoading ||
											agentSettings.isError ||
											agentSettings.data?.capabilities?.semanticLayer !== true
										}
										onChange={setSemanticLayerMode}
									/>
									<UserGroupDataAccess
										databaseAccess={databaseAccess}
										docsAccess={docsAccess}
										filesAccess={filesAccess}
										columnSecurity={columnSecurityRegistry}
										columnPolicies={columnPolicies}
										rowSecurity={rowSecurityRegistry}
										rowPolicies={rowPolicies}
										isColumnSecurityLicensed={hasRowLevelSecurity}
										columnSecurityState={columnSecurityState}
										rowSecurityState={rowSecurityState}
										showRowPolicyValidationErrors={showRowPolicyValidationErrors}
										onDatabaseAccessChange={handleDatabaseAccessChange}
										onDocsAccessChange={setDocsAccess}
										onFilesAccessChange={setFilesAccess}
										onColumnPoliciesChange={setColumnPolicies}
										onRowPoliciesChange={setRowPolicies}
										onRetryColumnSecurity={() => void columnSecurity.refetch()}
										onRetryRowSecurity={() => void rowSecurity.refetch()}
									/>
									<ConditionalRulesHelp groupName={name} />
								</div>
							)}
							{activeTab === 'mcp' && (
								<UserGroupMcpAccess
									mcpAccess={mcpAccess}
									savedMcpAccess={existingGroup?.mcpAccess ?? EMPTY_MCP_ACCESS}
									isLicensed={hasRowLevelSecurity}
									onMcpAccessChange={setMcpAccess}
								/>
							)}
							{activeTab === 'skills' && (
								<UserGroupSkills
									isDefaultGroup={existingGroup?.isDefault === true}
									isLicensed={hasRowLevelSecurity}
									skillsAccess={skillsAccess}
									savedSkillsAccess={existingGroup?.skillsAccess ?? EMPTY_SKILLS_ACCESS}
									preloadedSkills={preloadedSkills}
									allUsersSkillsAccess={allUsersGroup?.skillsAccess ?? EMPTY_SKILLS_ACCESS}
									allUsersPreloadedSkills={allUsersGroup?.preloadedSkills ?? []}
									onChange={handleSkillsChange}
								/>
							)}
							{activeTab === 'folders' && !existingGroup?.isDefault && (
								<UserGroupFolders
									groupId={existingGroup?.id ?? null}
									folderIds={storyFolderIds}
									savedFolderIds={savedStoryFolderIds}
									isLicensed={hasRowLevelSecurity}
									onFolderIdsChange={setEditedStoryFolderIds}
									onFolderCreated={(folderId) =>
										setEditedStoryFolderIds((current) => current && [...current, folderId])
									}
								/>
							)}
							{activeTab === 'budget' && (
								<UserGroupBudget
									groupId={existingGroup?.id ?? null}
									isLicensed={hasMemberBudget}
									isDefaultGroup={existingGroup?.isDefault === true}
									isLoading={memberBudgetOverview.isLoading || userGroupOverview.isLoading}
									isError={memberBudgetOverview.isError || userGroupOverview.isError}
									limitUsd={groupBudgetUsd}
									sharedLimitUsd={groupSharedBudgetUsd}
									defaultLimitUsd={memberBudgetOverview.data?.defaultLimitUsd ?? 0}
									period={memberBudgetOverview.data?.period ?? DEFAULT_MEMBER_BUDGET_PERIOD}
									members={groupBudgetMembers}
									groups={memberBudgetOverview.data?.groups ?? []}
									onLimitChange={setGroupBudgetUsd}
									onSharedLimitChange={setGroupSharedBudgetUsd}
								/>
							)}
							{activeTab === 'advanced' && (
								<UserGroupAdvancedSettings
									showAllSettings={showAllSettings}
									onShowAllSettingsChange={setShowAllSettings}
									advancedContextExplorer={advancedContextExplorer}
									onAdvancedContextExplorerChange={setAdvancedContextExplorer}
									isDefaultGroup={existingGroup?.isDefault === true}
									allUsersGroup={allUsersGroup}
								/>
							)}
							{activeTab === 'sso' && (hasSsoTab || isSsoConfigLoading) && (
								<div className='flex min-h-64 flex-col gap-5'>
									{existingGroup?.isDefault ? (
										<DefaultGroupSsoStatus
											licenseState={ssoLicenseState}
											oidcState={oidcConfigurationState}
											microsoftState={microsoftConfigurationState}
											onRetryOidc={() => retrySsoConfiguration(oidcConfig)}
											onRetryMicrosoft={() => retrySsoConfiguration(microsoftConfig)}
										/>
									) : (
										<>
											{ssoLicenseState !== 'ready' && (
												<SsoAvailabilityStatus
													state={ssoLicenseState}
													onRetry={() => void licenseFeatures.refetch()}
												/>
											)}
											{ssoLicenseState === 'ready' &&
												!hasConfiguredSsoProvider &&
												isSsoConfigLoading && (
													<p className='text-sm text-muted-foreground'><LocalizedText text={"Loading SSO configuration..."} /></p>
												)}
											{hasConfiguredSsoProvider && (
												<>
													{(hasStoredOidcMappings ||
														oidcConfigurationState !== 'unavailable') && (
														<UserGroupSsoMapping
															key={`${existingGroup?.id ?? 'new'}:oidc`}
															identifiers={ssoMappings.providers.oidc}
															provider='oidc'
															providerName={oidcConfig.data?.providerName ?? 'OIDC'}
															currentGroupId={existingGroup?.id}
															effectiveEnvMappings={
																effectiveOidcEnvMappings.isSuccess
																	? effectiveOidcEnvMappings.data
																	: []
															}
															envMappingsState={oidcEnvMappingsState}
															onRetryEnvMappings={() =>
																void effectiveOidcEnvMappings.refetch()
															}
															configurationState={oidcConfigurationState}
															onRetryConfiguration={() =>
																retrySsoConfiguration(oidcConfig)
															}
															onChange={(oidc) =>
																setSsoMappings(
																	normalizeUserGroupSsoMappings({
																		...ssoMappings,
																		providers: { ...ssoMappings.providers, oidc },
																	}),
																)
															}
														/>
													)}
													{(hasStoredMicrosoftMappings ||
														microsoftConfigurationState !== 'unavailable') && (
														<UserGroupSsoMapping
															key={`${existingGroup?.id ?? 'new'}:microsoft`}
															identifiers={ssoMappings.providers.microsoft}
															provider='microsoft'
															providerName='Microsoft Entra'
															currentGroupId={existingGroup?.id}
															effectiveEnvMappings={
																effectiveMicrosoftEnvMappings.isSuccess
																	? effectiveMicrosoftEnvMappings.data
																	: []
															}
															envMappingsState={microsoftEnvMappingsState}
															onRetryEnvMappings={() =>
																void effectiveMicrosoftEnvMappings.refetch()
															}
															configurationState={microsoftConfigurationState}
															onRetryConfiguration={() =>
																retrySsoConfiguration(microsoftConfig)
															}
															onChange={(microsoft) =>
																setSsoMappings(
																	normalizeUserGroupSsoMappings({
																		...ssoMappings,
																		providers: {
																			...ssoMappings.providers,
																			microsoft,
																		},
																	}),
																)
															}
														/>
													)}
													<DefaultProjectRole
														value={ssoMappings.defaultProjectRole ?? null}
														onChange={(defaultProjectRole) =>
															setSsoMappings(
																normalizeUserGroupSsoMappings({
																	...ssoMappings,
																	defaultProjectRole,
																}),
															)
														}
													/>
												</>
											)}
										</>
									)}
								</div>
							)}
						</TabPanel>
					</fieldset>
				</div>
				{formError && <p className='text-sm text-destructive'>{formError}</p>}
				<div className='flex flex-wrap justify-between gap-2'>
					{!readOnly && existingGroup && !existingGroup.isDefault ? (
						<Button variant='destructive' className='rounded-full' onClick={() => setConfirmDelete(true)}><LocalizedText text={"Delete group"} /></Button>
					) : (
						<span />
					)}
					{(readOnly
						? hasGroupBudgetChanges || hasGroupSharedBudgetChanges || hasStoryFolderChanges
						: hasUnsavedChanges) && (
						<div className='ml-auto flex gap-2'>
							<Button variant='ghost' className='rounded-full border' onClick={handleCancel}><LocalizedText text={"Cancel"} /></Button>
							<Button
								variant='primary-gradient'
								className='rounded-full'
								onClick={handleSave}
								disabled={!existingGroup?.isDefault && name.trim().length === 0}
								isLoading={
									createGroup.isPending || updateGroup.isPending || updateLocalSettings.isPending
								}
							><LocalizedText text={"Save"} /></Button>
						</div>
					)}
				</div>
			</div>

			<ConfirmationDialog
				open={confirmDelete}
				onOpenChange={setConfirmDelete}
				title={formatLocaleText(translateSettingsText, "Delete {0}?", [existingGroup?.name])}
				description={t("This removes the group and all of its user memberships.")}
				confirmLabel={translateSettingsText("Delete")}
				onConfirm={handleDelete}
				isPending={deleteGroup.isPending}
				preventCloseWhilePending
			/>

			<ConfirmationDialog
				open={isShareRevocationOpen}
				onOpenChange={setIsShareRevocationOpen}
				title={t("Unshare content shared with everyone?")}
				description={shareRevocation ? describeShareRevocation(shareRevocation, t, locale) : ''}
				confirmLabel={translateSettingsText("Unshare and save")}
				onConfirm={handleConfirmShareRevocation}
				isPending={isRevokingShares}
				preventCloseWhilePending
			/>
		</>
	);
}

function LockedTabLabel({ label }: { label: TabBarItem<UserGroupEditorTab>['label'] }) {
	return (
		<span className='flex items-center gap-1.5'>
			{label}
			<span
				aria-hidden='true'
				className='inline-flex size-5 items-center justify-center rounded-full bg-primary/10 text-primary'
			>
				<Lock className='size-3' />
			</span>
		</span>
	);
}

function describeShareRevocation(
	{ chatCount, storyCount, automationCount }: ProjectWideShareRevocation,
	t: (text: string) => string,
	locale: string,
): string {
	const items = [
		pluralizeShareItem(chatCount, 'chat', 'chats', t),
		pluralizeShareItem(storyCount, 'story', 'stories', t),
		pluralizeShareItem(automationCount, 'automation', 'automations', t),
	].filter((item): item is string => item !== null);
	const conjunction = locale === 'zh-CN' ? '、' : items.length > 1 ? ' and ' : '';
	const itemsText =
		items.length > 2 ? `${items.slice(0, -1).join(', ')}${conjunction}${items.at(-1)}` : items.join(conjunction);
	return formatLocaleText(
		t,
		'Turning off sharing to the entire project unshares {0} currently shared with all project members. Their owners can share them again with their groups.',
		[itemsText],
	);
}

function pluralizeShareItem(
	count: number,
	singular: string,
	plural: string,
	t: (text: string) => string,
): string | null {
	if (count === 0) {
		return null;
	}
	return count === 1 ? t(`1 ${singular}`) : formatLocaleText(t, `{0} ${plural}`, [count]);
}

function listShareTargetGroups(
	groups: ReadonlyArray<{ id: string; name: string; isDefault: boolean; isLocked?: boolean }> | undefined,
	currentGroupId: string | undefined,
): ShareTargetGroupOption[] {
	return (groups ?? [])
		.filter((group) => !group.isDefault && !group.isLocked && group.id !== currentGroupId)
		.map((group) => ({ id: group.id, name: group.name }));
}

function isProjectSharingAllowedByDefault(
	groups: ReadonlyArray<{ isDefault: boolean; projectSharing?: ProjectSharingPermission }> | undefined,
): boolean | undefined {
	const defaultGroup = groups?.find((group) => group.isDefault);
	return defaultGroup ? defaultGroup.projectSharing !== 'blocked' : undefined;
}

type SsoConfigurationState = 'ready' | 'loading' | 'error' | 'unavailable';

function resolveSsoConfigurationState(
	licenseState: SsoConfigurationState,
	query: { isLoading: boolean; isError: boolean },
	isConfigured: boolean,
): SsoConfigurationState {
	if (licenseState !== 'ready') {
		return licenseState;
	}
	if (query.isLoading) {
		return 'loading';
	}
	if (query.isError) {
		return 'error';
	}
	return isConfigured ? 'ready' : 'unavailable';
}

export function DefaultProjectRole({
	value,
	onChange,
}: {
	value: UserRole | null;
	onChange: (role: UserRole | null) => void;
}) {
	return (
		<div className='flex max-w-sm flex-col gap-2'>
			<label htmlFor='user-group-default-project-role' className='text-sm font-medium'><LocalizedText text={"Default project role"} /></label>
			<p className='text-xs text-muted-foreground'><LocalizedText text={"Will assign this project role to users signing up with SSO"} /></p>
			<Select
				value={value ?? 'none'}
				onValueChange={(role) => onChange(role === 'none' ? null : (role as UserRole))}
			>
				<SelectTrigger id='user-group-default-project-role' className='w-56'>
					<SelectValue />
				</SelectTrigger>
				<SelectContent>
					<SelectItem value='none'><LocalizedText text={"Use organization role"} /></SelectItem>
					{defaultProjectRoleOptions.map((role) => (
						<SelectItem key={role} value={role}>
							{USER_ROLE_LABELS[role]}
						</SelectItem>
					))}
				</SelectContent>
			</Select>
		</div>
	);
}

function SsoAvailabilityStatus({
	state,
	onRetry,
}: {
	state: Exclude<SsoConfigurationState, 'ready'>;
	onRetry: () => void;
}) {
	if (state === 'unavailable') {
		return null;
	}
	return (
		<div className='flex items-center justify-between gap-3 rounded-lg border p-3'>
			<p className={state === 'error' ? 'text-sm text-destructive' : 'text-sm text-muted-foreground'}>
				{state === 'loading' ? <LocalizedText text={"Loading SSO availability..."} /> : <LocalizedText text={"Failed to load SSO availability."} />}
			</p>
			{state === 'error' && (
				<Button type='button' variant='outline' size='sm' onClick={onRetry}><LocalizedText text={"Retry"} /></Button>
			)}
		</div>
	);
}

function DefaultGroupSsoStatus({
	licenseState,
	oidcState,
	microsoftState,
	onRetryOidc,
	onRetryMicrosoft,
}: {
	licenseState: SsoConfigurationState;
	oidcState: SsoConfigurationState;
	microsoftState: SsoConfigurationState;
	onRetryOidc: () => void;
	onRetryMicrosoft: () => void;
}) {
	if (licenseState === 'loading') {
		return <p className='text-sm text-muted-foreground'><LocalizedText text={"Loading SSO availability..."} /></p>;
	}
	if (oidcState === 'loading' || microsoftState === 'loading') {
		return <p className='text-sm text-muted-foreground'><LocalizedText text={"Loading SSO configuration..."} /></p>;
	}
	if (oidcState === 'error' || microsoftState === 'error') {
		return (
			<div className='flex flex-wrap items-center gap-2 rounded-lg border p-3'>
				<p className='mr-auto text-sm text-destructive'>
					{licenseState === 'error'
						? <LocalizedText text={"Failed to load SSO availability."} />
						: <LocalizedText text={"Failed to load SSO configuration."} />}
				</p>
				{oidcState === 'error' && (
					<Button type='button' variant='outline' size='sm' onClick={onRetryOidc}><LocalizedText text={"Retry OIDC"} /></Button>
				)}
				{microsoftState === 'error' && (
					<Button type='button' variant='outline' size='sm' onClick={onRetryMicrosoft}><LocalizedText text={"Retry Microsoft Entra"} /></Button>
				)}
			</div>
		);
	}
	if (oidcState !== 'ready' && microsoftState !== 'ready') {
		return null;
	}
	return (
		<p className='rounded-lg border bg-muted/40 p-3 text-sm text-muted-foreground'><LocalizedText text={"All Users already includes everyone with project access and cannot be mapped."} /></p>
	);
}

export function ConditionalRulesHelp({ groupName }: { groupName: string }) {
	const { t } = useLocale();
	const { isCopied, copy } = useCopyToClipboard();
	const normalizedName = groupName.trim();
	const rulesFile = useQuery(trpc.contextExplorer.readFile.queryOptions({ path: 'RULES.md' }));
	const groupSpecificRules = useMemo(() => {
		if (!normalizedName || !rulesFile.data?.content) {
			return '';
		}
		try {
			return extractConditionalGroupContent(rulesFile.data.content, normalizedName);
		} catch {
			return '';
		}
	}, [normalizedName, rulesFile.data?.content]);
	const exampleSnippet = normalizedName
		? `{% if group(${JSON.stringify(normalizedName)}) %}\nGroup-specific instructions...\n{% endif %}`
		: null;
	const snippet = groupSpecificRules || exampleSnippet;

	return (
		<section className='flex min-w-0 flex-col gap-3 border-t pt-5'>
			<div>
				<h3 className='text-sm font-medium'><LocalizedText text={"Conditional Rules"} /></h3>
				{normalizedName && !rulesFile.isLoading && (
					<p className='text-xs text-muted-foreground'>
						{groupSpecificRules
							? <LocalizedText text={"This group has specific rules in RULES.md."} />
							: <LocalizedText text={"Add a conditional block to RULES.md to give this group specific rules."} />}
					</p>
				)}
			</div>
			{!normalizedName ? (
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Enter a group name to generate a snippet."} /></p>
			) : rulesFile.isLoading ? (
				<p className='text-xs text-muted-foreground'><LocalizedText text={"Loading RULES.md..."} /></p>
			) : snippet ? (
				<div className='relative min-w-0 rounded-md bg-muted p-3 pr-12'>
					<pre className='whitespace-pre-wrap break-words text-xs [overflow-wrap:anywhere]'>
						<code>{snippet}</code>
					</pre>
					<Button
						type='button'
						variant='ghost'
						size='icon-sm'
						className='absolute right-2 top-2'
						aria-label={t("Copy conditional rules snippet")}
						onClick={() => void copy(snippet)}
					>
						{isCopied ? <Check className='size-3.5' /> : <Copy className='size-3.5' />}
					</Button>
				</div>
			) : null}
		</section>
	);
}

export function UserGroupSemanticLayerMode({
	value,
	projectMode,
	allUsersMode = null,
	isDefaultGroup = false,
	isConfigured,
	disabled,
	onChange,
}: {
	value: SemanticLayerMode | null;
	projectMode: SemanticLayerMode;
	allUsersMode?: SemanticLayerMode | null;
	isDefaultGroup?: boolean;
	isConfigured: boolean;
	disabled: boolean;
	onChange: (mode: SemanticLayerMode | null) => void;
}) {
	const { t } = useLocale();
	const selectId = 'user-group-semantic-layer-mode';
	const combinedMode = resolveSemanticLayerModeOverride([allUsersMode, value]) ?? projectMode;
	const capabilities = SEMANTIC_LAYER_MODE_CAPABILITIES[combinedMode];
	const description = !isConfigured
		? 'No semantic layer is configured for this project.'
		: value === null
			? `Use the project setting: ${SEMANTIC_LAYER_MODE_DETAILS[projectMode].label}.`
			: SEMANTIC_LAYER_MODE_DETAILS[value].description;

	return (
		<div className='flex flex-col gap-2'>
			<SettingsControlRow
				id={selectId}
				label={t("Semantic layer")}
				description={description}
				className='flex-col items-stretch gap-3 rounded-lg border p-4 sm:flex-row sm:items-center'
				control={
					<Select
						value={value ?? 'project-default'}
						onValueChange={(nextValue) => {
							if (nextValue === 'project-default') {
								onChange(null);
							} else if (isSemanticLayerMode(nextValue)) {
								onChange(nextValue);
							}
						}}
						disabled={disabled}
					>
						<SelectTrigger id={selectId} className='w-full sm:w-56'>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							<SelectItem value='project-default'><LocalizedText text={"Project default ("} />{SEMANTIC_LAYER_MODE_DETAILS[projectMode].label})
							</SelectItem>
							{SEMANTIC_LAYER_MODES.map((mode) => (
								<SelectItem key={mode} value={mode}>
									{SEMANTIC_LAYER_MODE_DETAILS[mode].label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
				}
			/>
			{isConfigured &&
				(isDefaultGroup ? (
					<p className='rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground'><LocalizedText text={"Applies to everyone. Access explicitly enabled here cannot be removed by another group. Keep Project default to let custom groups control semantic access."} /></p>
				) : (
					<div className='rounded-lg bg-muted/40 px-3 py-2 text-xs text-muted-foreground' aria-live='polite'>
						<p><LocalizedText text={"Baseline for members of this group:"} />{' '}
							<span className='font-medium text-foreground'>
								{SEMANTIC_LAYER_MODE_DETAILS[combinedMode].label}
							</span><LocalizedText text={". Other group memberships can broaden this access."} /></p>
						<p className='mt-1'><LocalizedText text={"Semantic queries: "} />{capabilities.semanticQueries ? <LocalizedText text={"Allowed"} /> : <LocalizedText text={"Blocked"} />}<LocalizedText text={" · Warehouse SQL:"} />{' '}
							{capabilities.warehouseSql ? <LocalizedText text={"Allowed"} /> : <LocalizedText text={"Blocked"} />}
						</p>
					</div>
				))}
		</div>
	);
}

export function hasUserGroupEditorChanges(
	group: UserGroupEditorGroup,
	values: {
		name: string;
		featureGrants: UserGroupFeature[];
		toolCallDensityPolicy: ToolCallDensityPolicy;
		projectSharing?: ProjectSharingPermission;
		shareTargets?: GroupShareTargets;
		showAllSettings?: boolean;
		advancedContextExplorer?: boolean;
		preloadedSkills?: string[];
		databaseAccess: DatabaseContextAccess;
		docsAccess?: DocsContextAccess;
		filesAccess?: FilesContextAccess;
		mcpAccess?: McpAccess;
		skillsAccess?: SkillsAccess;
		ssoMappings?: UserGroupSsoMappings;
		llmConfigIds?: string[];
		llmModelIdsByConfig?: LlmModelIdsByConfig;
		columnPolicies?: UserGroupColumnPolicies;
		rowPolicies?: UserGroupRowPolicies;
		semanticLayerMode?: SemanticLayerMode | null;
	},
): boolean {
	return (
		(!group.isDefault && values.name.trim() !== group.name.trim()) ||
		!haveSameItems(values.featureGrants, group.featureGrants) ||
		values.toolCallDensityPolicy.defaultDensity !== group.toolCallDensityPolicy.defaultDensity ||
		values.toolCallDensityPolicy.canChange !== group.toolCallDensityPolicy.canChange ||
		(values.projectSharing ?? group.projectSharing) !== group.projectSharing ||
		!haveSameShareTargets(
			values.shareTargets ?? group.shareTargets ?? DEFAULT_GROUP_SHARE_TARGETS,
			group.shareTargets ?? DEFAULT_GROUP_SHARE_TARGETS,
		) ||
		(values.showAllSettings ?? group.showAllSettings) !== group.showAllSettings ||
		(values.advancedContextExplorer ?? group.advancedContextExplorer) !== group.advancedContextExplorer ||
		!haveSameOrderedItems(values.preloadedSkills ?? group.preloadedSkills, group.preloadedSkills) ||
		!haveSameDatabaseAccess(values.databaseAccess, group.databaseAccess) ||
		!haveSameFileTreeAccess(values.docsAccess ?? group.docsAccess, group.docsAccess) ||
		!haveSameFileTreeAccess(values.filesAccess ?? group.filesAccess, group.filesAccess) ||
		!haveSameMcpAccess(values.mcpAccess ?? group.mcpAccess, group.mcpAccess) ||
		!haveSameSkillsAccess(values.skillsAccess ?? group.skillsAccess, group.skillsAccess) ||
		!haveSameSsoMappings(values.ssoMappings ?? group.ssoMappings, group.ssoMappings) ||
		!haveSameItems(values.llmConfigIds ?? group.llmConfigIds, group.llmConfigIds) ||
		!haveSameModelIdsByConfig(values.llmModelIdsByConfig ?? group.llmModelIdsByConfig, group.llmModelIdsByConfig) ||
		!haveSameColumnPolicies(
			values.columnPolicies ?? group.columnPolicies ?? EMPTY_USER_GROUP_COLUMN_POLICIES,
			group.columnPolicies ?? EMPTY_USER_GROUP_COLUMN_POLICIES,
		) ||
		(values.semanticLayerMode === undefined ? group.semanticLayerMode : values.semanticLayerMode) !==
			group.semanticLayerMode ||
		!haveSameRowPolicies(
			values.rowPolicies ?? group.rowPolicies ?? EMPTY_USER_GROUP_ROW_POLICIES,
			group.rowPolicies ?? EMPTY_USER_GROUP_ROW_POLICIES,
		)
	);
}

export function invalidateUserGroupQueries(queryClient: QueryClient) {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: trpc.userGroup.overview.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.userGroup.effectiveAccess.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.userGroup.effectiveAccessForUser.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.userGroup.effectiveOidcEnvMappings.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.userGroup.effectiveMicrosoftEnvMappings.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.project.getDatabaseObjects.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.project.getLlmAccessReadiness.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.project.listTransferRecipients.queryKey() }),
		queryClient.invalidateQueries({ queryKey: trpc.story.listTransferRecipients.queryKey() }),
		queryClient.invalidateQueries({ queryKey: [['memberBudget']] }),
		queryClient.invalidateQueries({ queryKey: trpc.storyFolder.access.queryKey() }),
	]);
}

function invalidateShareQueries(queryClient: QueryClient) {
	return Promise.all([
		queryClient.invalidateQueries({ queryKey: [['sharedChat']] }),
		queryClient.invalidateQueries({ queryKey: [['storyShare']] }),
	]);
}

function resolveSavedGroupBudget(
	group: UserGroupEditorGroup | null,
	overview: { defaultLimitUsd: number; groups: Array<{ id: string; limitUsd: number | null }> } | undefined,
): number | null {
	if (!group || !overview) {
		return null;
	}
	if (group.isDefault) {
		return overview.defaultLimitUsd;
	}
	return overview.groups.find((candidate) => candidate.id === group.id)?.limitUsd ?? null;
}

function resolveSavedGroupSharedBudget(
	group: UserGroupEditorGroup | null,
	overview: { groups: Array<{ id: string; sharedLimitUsd: number | null }> } | undefined,
): number | null {
	if (!group || !overview) {
		return null;
	}
	return overview.groups.find((candidate) => candidate.id === group.id)?.sharedLimitUsd ?? null;
}

function buildGroupBudgetMembers(
	budgetMembers: Array<{
		id: string;
		name: string;
		email: string;
		spendUsd: number;
		personalLimitUsd: number | null;
		groupIds: string[];
	}>,
	userGroups:
		| {
				users: Array<{ id: string; name: string; email: string }>;
				memberships: Array<{ groupId: string; userId: string }>;
		  }
		| undefined,
) {
	if (!userGroups) {
		return budgetMembers;
	}

	const budgetByUserId = new Map(budgetMembers.map((member) => [member.id, member]));
	const groupIdsByUserId = new Map<string, string[]>();
	for (const membership of userGroups.memberships) {
		groupIdsByUserId.set(membership.userId, [
			...(groupIdsByUserId.get(membership.userId) ?? []),
			membership.groupId,
		]);
	}

	return userGroups.users.map((user) => {
		const budget = budgetByUserId.get(user.id);
		return {
			id: user.id,
			name: user.name,
			email: user.email,
			spendUsd: budget?.spendUsd ?? 0,
			personalLimitUsd: budget?.personalLimitUsd ?? null,
			groupIds: groupIdsByUserId.get(user.id) ?? [],
		};
	});
}

function UserGroupFeatures({
	featureGrants,
	onFeatureGrantsChange,
	isDefaultGroup,
	allUsersFeatureGrants,
	allUsersFeatureGrantsState,
	onRetryAllUsersFeatureGrants,
	defaultAllowsProjectSharing,
	projectSharing,
	onProjectSharingChange,
	groupName,
	shareTargets,
	shareTargetGroups,
	onShareTargetsChange,
	toolCallDensityPolicy,
	onToolCallDensityPolicyChange,
}: {
	featureGrants: UserGroupFeature[];
	onFeatureGrantsChange: (featureGrants: UserGroupFeature[]) => void;
	isDefaultGroup: boolean;
	allUsersFeatureGrants: UserGroupFeature[];
	allUsersFeatureGrantsState: 'loading' | 'error' | 'ready';
	onRetryAllUsersFeatureGrants: () => void;
	defaultAllowsProjectSharing: boolean | undefined;
	projectSharing: ProjectSharingPermission;
	onProjectSharingChange: (value: ProjectSharingPermission) => void;
	groupName: string;
	shareTargets: GroupShareTargets;
	shareTargetGroups: ShareTargetGroupOption[];
	onShareTargetsChange: (shareTargets: GroupShareTargets) => void;
	toolCallDensityPolicy: ToolCallDensityPolicy;
	onToolCallDensityPolicyChange: (policy: ToolCallDensityPolicy) => void;
}) {
	const { t } = useLocale();
	const offeredFeatures = useOfferedUserGroupFeatures();
	const configuredInheritedFeatureGrants = isDefaultGroup ? [] : allUsersFeatureGrants;
	const effectiveFeatureGrants = withSatisfiedFeatureDependencies([
		...new Set([...featureGrants, ...configuredInheritedFeatureGrants]),
	]);
	const inheritedFeatureGrants = configuredInheritedFeatureGrants.filter((feature) =>
		effectiveFeatureGrants.includes(feature),
	);
	const resolutionDisabledReason =
		allUsersFeatureGrantsState === 'loading'
			? 'Loading All Users feature access.'
			: allUsersFeatureGrantsState === 'error'
				? 'All Users feature access is unavailable.'
				: undefined;
	return (
		<div className='flex flex-col gap-6'>
			<div className='flex flex-col gap-3'>
				<div>
					<h3 className='text-sm font-medium'><LocalizedText text={"Allowed features"} /></h3>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Choose which product features this group can use."} /></p>
				</div>
				{allUsersFeatureGrantsState !== 'ready' && (
					<div className='flex min-h-11 items-center justify-between gap-3 rounded-lg border px-3 py-2'>
						<p className='text-sm text-muted-foreground'>
							{allUsersFeatureGrantsState === 'loading'
								? <LocalizedText text={"Loading All Users feature access..."} />
								: <LocalizedText text={"Failed to load All Users feature access."} />}
						</p>
						{allUsersFeatureGrantsState === 'error' && (
							<Button type='button' size='sm' variant='outline' onClick={onRetryAllUsersFeatureGrants}><LocalizedText text={"Retry"} /></Button>
						)}
					</div>
				)}
				<div className='grid grid-cols-1 gap-3 sm:grid-cols-2'>
					{offeredFeatures.map((feature) => (
						<UserGroupFeatureCard
							key={feature.key}
							feature={feature}
							selected={featureGrants.includes(feature.key)}
							inherited={inheritedFeatureGrants.includes(feature.key)}
							effectiveSelected={effectiveFeatureGrants.includes(feature.key)}
							disabledReason={
								resolutionDisabledReason ??
								(featureGrants.includes(feature.key)
									? undefined
									: missingPrerequisiteReason(feature, effectiveFeatureGrants))
							}
							onSelectedChange={(selected) =>
								onFeatureGrantsChange(
									toggleFeatureGrant(
										featureGrants,
										feature.key,
										selected,
										configuredInheritedFeatureGrants,
									),
								)
							}
						/>
					))}
				</div>
			</div>

			<UserGroupProjectSharing
				isDefaultGroup={isDefaultGroup}
				groupName={groupName}
				defaultAllowed={defaultAllowsProjectSharing}
				value={projectSharing}
				onChange={onProjectSharingChange}
				shareTargets={shareTargets}
				shareTargetGroups={shareTargetGroups}
				onShareTargetsChange={onShareTargetsChange}
			/>

			<div className='flex flex-col gap-3'>
				<div>
					<h3 className='text-sm font-medium'><LocalizedText text={"Tool call density"} /></h3>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"Set how tool calls appear for this group."} /></p>
				</div>
				<div className='flex items-center justify-between gap-4 rounded-lg border p-3'>
					<div>
						<p className='text-sm font-medium'><LocalizedText text={"Default density"} /></p>
						<p className='text-xs text-muted-foreground'>
							{toolCallDensityPolicy.canChange
								? <LocalizedText text={"Members start with this setting."} />
								: <LocalizedText text={"Members always use this setting."} />}
						</p>
					</div>
					<ToolCallDensitySlider
						value={toolCallDensityPolicy.defaultDensity}
						onValueChange={(defaultDensity) =>
							onToolCallDensityPolicyChange({ ...toolCallDensityPolicy, defaultDensity })
						}
					/>
				</div>
				<UserGroupSwitchRow
					id='user-group-density-can-change'
					label={t("Let users choose")}
					description={t("Members can override the default in their account settings.")}
					checked={toolCallDensityPolicy.canChange}
					onCheckedChange={(canChange) =>
						onToolCallDensityPolicyChange({ ...toolCallDensityPolicy, canChange })
					}
				/>
			</div>
		</div>
	);
}

function haveSameItems<T>(left: T[], right: T[]): boolean {
	const leftItems = new Set(left);
	const rightItems = new Set(right);
	return leftItems.size === rightItems.size && [...leftItems].every((item) => rightItems.has(item));
}

function haveSameModelIdsByConfig(left: LlmModelIdsByConfig, right: LlmModelIdsByConfig): boolean {
	const leftConfigIds = Object.keys(left);
	const rightConfigIds = Object.keys(right);
	return (
		haveSameItems(leftConfigIds, rightConfigIds) &&
		leftConfigIds.every((configId) => haveSameItems(left[configId], right[configId] ?? []))
	);
}

function haveSameOrderedItems<T>(left: readonly T[], right: readonly T[]): boolean {
	return left.length === right.length && left.every((item, index) => item === right[index]);
}

function haveSameShareTargets(left: GroupShareTargets, right: GroupShareTargets): boolean {
	return left.includeOwnGroup === right.includeOwnGroup && haveSameItems(left.groupIds, right.groupIds);
}

function haveSameDatabaseAccess(left: DatabaseContextAccess, right: DatabaseContextAccess): boolean {
	return (
		JSON.stringify(normalizeDatabaseContextAccess(left)) === JSON.stringify(normalizeDatabaseContextAccess(right))
	);
}

function haveSameFileTreeAccess(left: FileTreeAccess, right: FileTreeAccess): boolean {
	return JSON.stringify(normalizeFileTreeAccess(left)) === JSON.stringify(normalizeFileTreeAccess(right));
}

function haveSameMcpAccess(left: McpAccess, right: McpAccess): boolean {
	return JSON.stringify(normalizeMcpAccess(left)) === JSON.stringify(normalizeMcpAccess(right));
}

function haveSameSkillsAccess(left: SkillsAccess, right: SkillsAccess): boolean {
	return JSON.stringify(normalizeSkillsAccess(left)) === JSON.stringify(normalizeSkillsAccess(right));
}

function haveSameSsoMappings(left: UserGroupSsoMappings, right: UserGroupSsoMappings): boolean {
	return JSON.stringify(normalizeUserGroupSsoMappings(left)) === JSON.stringify(normalizeUserGroupSsoMappings(right));
}

function haveSameColumnPolicies(left: UserGroupColumnPolicies, right: UserGroupColumnPolicies): boolean {
	try {
		return (
			JSON.stringify(normalizeUserGroupColumnPolicies(left)) ===
			JSON.stringify(normalizeUserGroupColumnPolicies(right))
		);
	} catch {
		return false;
	}
}

function haveSameRowPolicies(left: UserGroupRowPolicies, right: UserGroupRowPolicies): boolean {
	try {
		return (
			JSON.stringify(normalizeUserGroupRowPolicies(left)) === JSON.stringify(normalizeUserGroupRowPolicies(right))
		);
	} catch {
		return false;
	}
}

function toggleFeatureGrant(
	grants: UserGroupFeature[],
	feature: UserGroupFeature,
	selected: boolean,
	inheritedGrants: UserGroupFeature[] = [],
): UserGroupFeature[] {
	if (selected) {
		return [...new Set([...grants, feature])];
	}

	const nextGrants = grants.filter((key) => key !== feature);
	const effectiveGrants = withSatisfiedFeatureDependencies([...new Set([...nextGrants, ...inheritedGrants])]);
	if (effectiveGrants.includes(feature)) {
		return nextGrants;
	}

	const dependentGrants = new Set(
		USER_GROUP_FEATURE_DEFINITIONS.filter((definition) => definition.requires === feature).map(
			(definition) => definition.key,
		),
	);
	return nextGrants.filter((grant) => !dependentGrants.has(grant));
}

function missingPrerequisiteReason(
	feature: UserGroupFeatureDefinition,
	grants: UserGroupFeature[],
): string | undefined {
	if (!feature.requires || grants.includes(feature.requires)) {
		return undefined;
	}
	const prerequisite = USER_GROUP_FEATURE_DEFINITIONS.find((definition) => definition.key === feature.requires);
	return `Requires ${prerequisite?.label ?? feature.requires}.`;
}
