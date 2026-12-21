import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import {
	columnSecurityTableKey,
	type DatabaseContextAccess,
	DEFAULT_USER_GROUP_NAME,
	type DocsContextAccess,
	type FilesContextAccess,
	type FileTreeGrant,
	isDatabaseContextTableGranted,
	isMicrosoftEntraGroupId,
	MAX_PRELOADED_SKILLS,
	type McpAccess,
	normalizeDatabaseContextAccess,
	normalizeFileTreeAccess,
	normalizeFileTreePath,
	normalizeMcpAccess,
	normalizeProjectColumnSecurity,
	normalizeProjectRowSecurity,
	normalizeSkillsAccess,
	normalizeUserGroupColumnPolicies,
	normalizeUserGroupRowPolicies,
	normalizeUserGroupSsoMappings,
	PROJECT_SHARING_PERMISSIONS,
	type ProjectColumnSecurity,
	type ProjectRowSecurity,
	type ProjectSharingPermission,
	ROW_SECURITY_COMBINATORS,
	ROW_SECURITY_MAX_CONDITIONS,
	ROW_SECURITY_MAX_VALUE_LENGTH,
	ROW_SECURITY_OPERATORS,
	type RowSecurityOperator,
	SEMANTIC_LAYER_MODES,
	type SemanticLayerMode,
	type SkillsAccess,
	TOOL_CALL_DENSITIES,
	type ToolCallDensityPolicy,
	USER_ATTRIBUTE_NAME_PATTERN,
	USER_GROUP_FEATURES,
	USER_ROLES,
	type UserGroupColumnPolicies,
	type UserGroupFeature,
	type UserGroupRowPolicies,
	type UserGroupSsoMappings,
} from '@nao/shared';
import { parse } from 'yaml';
import { z } from 'zod';

import { type DatabaseContextCatalog, getDatabaseContextCatalog } from '../agents/user-rules';
import { parseFrontMatter } from '../utils/front-matter';
import { getDocsContextCatalog, getFilesContextCatalog } from './file-tree-catalog.service';

export const GROUPS_CONFIG_FILENAME = 'groups.yaml';
export const DEFAULT_GROUP_ID = 'default';
export const ALL_USERS_GROUP_ID = 'all_users';

const MAX_GROUPS = 10_000;
const MAX_GRANTS = 10_000;
const DOCS_PREFIX = 'docs/';
const MAX_PATTERNS = 200;
const MAX_MEMBERS = 100_000;
const MAX_SSO_GROUPS = 200;
const MCP_CONFIG_PATH = 'agent/mcps/mcp.json';
const LIST_OPERATORS = ['is-one-of', 'is-not-one-of'] as const satisfies RowSecurityOperator[];
const NULL_OPERATORS = ['is-null', 'is-not-null'] as const satisfies RowSecurityOperator[];
const VALUE_OPERATORS = ROW_SECURITY_OPERATORS.filter(
	(operator) =>
		!(LIST_OPERATORS as readonly string[]).includes(operator) &&
		!(NULL_OPERATORS as readonly string[]).includes(operator),
);

export const FEATURE_IDS = new Map(USER_GROUP_FEATURES.map((feature) => [toSnakeCase(feature), feature]));
export const ROW_OPERATOR_IDS = new Map(ROW_SECURITY_OPERATORS.map((operator) => [toSnakeCase(operator), operator]));

const groupIdSchema = z
	.string()
	.trim()
	.min(1)
	.max(80)
	.regex(/^[a-z][a-z0-9_]*$/, 'Group ids must be snake_case, like finance_team.');
const contextNameSchema = z.string().trim().min(1).max(255);
const skillNameSchema = z.string().trim().min(1).max(200);
const memberEmailSchema = z.string().trim().toLowerCase().email().max(320);
const filePathSchema = z
	.string()
	.refine((value) => normalizeFileTreePath(value) !== null, 'Invalid path.')
	.transform((value) => normalizeFileTreePath(value)!);
const fileGrantsSchema = z
	.array(z.object({ kind: z.enum(['folder', 'file']), path: filePathSchema }).strict())
	.max(MAX_GRANTS);
const rowValueSchema = z
	.union([z.string(), z.number()])
	.transform(String)
	.pipe(z.string().trim().min(1).max(ROW_SECURITY_MAX_VALUE_LENGTH));

const capabilitiesSchema = z
	.object({
		features: z.array(z.enum([...FEATURE_IDS.keys()] as [string, ...string[]])).max(USER_GROUP_FEATURES.length),
		tool_call_density: z
			.object({
				default_density: z.enum(TOOL_CALL_DENSITIES).default('detailed'),
				can_change: z.boolean().default(true),
			})
			.strict(),
		show_all_settings: z.boolean(),
		advanced_context_explorer: z.boolean(),
		semantic_layer_mode: z.enum(SEMANTIC_LAYER_MODES).nullable(),
		project_sharing: z.enum(PROJECT_SHARING_PERMISSIONS),
		share_targets: z
			.object({
				include_own_group: z.boolean().default(true),
				group_ids: z.array(groupIdSchema).max(MAX_GROUPS).default([]),
			})
			.strict(),
		mcp: z.discriminatedUnion('mode', [
			z.object({ mode: z.literal('all') }).strict(),
			z
				.object({
					mode: z.literal('restricted'),
					grants: z
						.array(
							z.discriminatedUnion('kind', [
								z.object({ kind: z.literal('server'), server: contextNameSchema }).strict(),
								z
									.object({
										kind: z.literal('tool'),
										server: contextNameSchema,
										tool: contextNameSchema,
									})
									.strict(),
							]),
						)
						.max(MAX_GRANTS)
						.default([]),
				})
				.strict(),
		]),
		skills: z.discriminatedUnion('mode', [
			z
				.object({
					mode: z.literal('all'),
					preloaded: z.array(skillNameSchema).max(MAX_PRELOADED_SKILLS).default([]),
				})
				.strict(),
			z
				.object({
					mode: z.literal('restricted'),
					allowed: z.array(skillNameSchema).max(MAX_GRANTS).default([]),
					preloaded: z.array(skillNameSchema).max(MAX_PRELOADED_SKILLS).default([]),
				})
				.strict(),
		]),
	})
	.strict()
	.partial();

const tableIdentityShape = {
	database_type: contextNameSchema,
	database: contextNameSchema,
	schema: contextNameSchema,
	table: contextNameSchema,
};

const accessSchema = z
	.object({
		databases: z.discriminatedUnion('mode', [
			z.object({ mode: z.literal('all'), strict: z.boolean().default(false) }).strict(),
			z
				.object({
					mode: z.literal('restricted'),
					strict: z.boolean().default(true),
					grants: z
						.array(
							z.discriminatedUnion('kind', [
								z
									.object({
										kind: z.literal('schema'),
										database_type: contextNameSchema,
										database: contextNameSchema,
										schema: contextNameSchema,
									})
									.strict(),
								z.object({ kind: z.literal('table'), ...tableIdentityShape }).strict(),
							]),
						)
						.max(MAX_GRANTS)
						.default([]),
					patterns: z.array(z.string().max(255)).max(MAX_PATTERNS).default([]),
				})
				.strict(),
		]),
		files: z.discriminatedUnion('mode', [
			z.object({ mode: z.literal('all'), docs_grants: fileGrantsSchema.optional() }).strict(),
			z.object({ mode: z.literal('restricted'), grants: fileGrantsSchema.default([]) }).strict(),
		]),
	})
	.strict()
	.partial();

const attributeConditionSchema = z
	.object({
		column: contextNameSchema,
		operator: z.enum(snakeCaseAll([...VALUE_OPERATORS, ...LIST_OPERATORS])),
		attribute: z
			.string()
			.regex(USER_ATTRIBUTE_NAME_PATTERN, 'Attribute names use lowercase letters, digits and _.'),
	})
	.strict();

const valueConditionSchema = z.discriminatedUnion('operator', [
	z
		.object({ column: contextNameSchema, operator: z.enum(snakeCaseAll(VALUE_OPERATORS)), value: rowValueSchema })
		.strict(),
	z
		.object({
			column: contextNameSchema,
			operator: z.enum(snakeCaseAll(LIST_OPERATORS)),
			values: z
				.array(rowValueSchema.refine((value) => !value.includes(','), 'List values cannot contain commas.'))
				.min(1),
		})
		.strict(),
	z.object({ column: contextNameSchema, operator: z.enum(snakeCaseAll(NULL_OPERATORS)) }).strict(),
]);

const rowConditionSchema = z.union([attributeConditionSchema, valueConditionSchema]);

const rowPolicySchema = z.discriminatedUnion('access', [
	z.object({ ...tableIdentityShape, access: z.literal('full') }).strict(),
	z.discriminatedUnion('mode', [
		z
			.object({
				...tableIdentityShape,
				access: z.literal('predicate'),
				mode: z.literal('guided'),
				combinator: z.enum(ROW_SECURITY_COMBINATORS).default('and'),
				conditions: z.array(rowConditionSchema).min(1).max(ROW_SECURITY_MAX_CONDITIONS),
			})
			.strict(),
		z
			.object({
				...tableIdentityShape,
				access: z.literal('predicate'),
				mode: z.literal('sql'),
				predicate: z
					.string()
					.trim()
					.max(ROW_SECURITY_MAX_VALUE_LENGTH)
					.regex(/^where\s+\S/i, 'SQL row policy predicates must start with WHERE followed by a condition.'),
			})
			.strict(),
	]),
]);

const columnNamesSchema = z
	.array(contextNameSchema)
	.min(1)
	.max(256)
	.refine((columns) => new Set(columns).size === columns.length, 'Columns must be unique.');

const columnPolicySchema = z.object({ ...tableIdentityShape, granted_columns: columnNamesSchema }).strict();

const protectedTablesSchema = z
	.object({
		rows: z
			.array(z.object({ ...tableIdentityShape, filter_columns: columnNamesSchema }).strict())
			.max(MAX_GRANTS)
			.refine(hasUniqueTables, 'Each table can only be listed once in protected_tables.rows.')
			.default([]),
		columns: z
			.array(z.object({ ...tableIdentityShape, hidden_columns: columnNamesSchema }).strict())
			.max(MAX_GRANTS)
			.refine(hasUniqueTables, 'Each table can only be listed once in protected_tables.columns.')
			.default([]),
	})
	.strict();

const policiesSchema = z
	.object({
		rows: z
			.array(rowPolicySchema)
			.max(MAX_GRANTS)
			.refine(
				(rows) => new Set(rows.map((row) => tableKey(row))).size === rows.length,
				'Each table can only have one row policy.',
			),
		columns: z
			.array(columnPolicySchema)
			.max(MAX_GRANTS)
			.refine(
				(columns) => new Set(columns.map((column) => tableKey(column))).size === columns.length,
				'Each table can only have one column policy.',
			),
	})
	.strict()
	.partial();

const ssoGroupsSchema = z
	.object({
		oidc: z.array(z.string().trim().min(1).max(255)).max(MAX_SSO_GROUPS).default([]),
		microsoft: z
			.array(z.string().trim().refine(isMicrosoftEntraGroupId, 'Invalid Microsoft Entra group object ID.'))
			.max(MAX_SSO_GROUPS)
			.default([]),
		default_project_role: z.enum(USER_ROLES).optional(),
	})
	.strict();

const groupEntrySchema = z
	.object({
		id: groupIdSchema,
		name: z.string().trim().min(1).max(80).optional(),
		list_of_emails: z.array(memberEmailSchema).max(MAX_MEMBERS).optional(),
		sso_groups: ssoGroupsSchema.optional(),
		capabilities: capabilitiesSchema.optional(),
		access: accessSchema.optional(),
		policies: policiesSchema.optional(),
	})
	.strict();

const fileSchema = z
	.object({
		groups: z.array(groupEntrySchema).max(MAX_GROUPS),
		protected_tables: protectedTablesSchema.nullish(),
		budget: z
			.unknown()
			.refine(
				(value) => value === null || value === undefined,
				'Budgets are not managed by groups.yaml yet. Configure them in the group settings.',
			)
			.optional(),
	})
	.strict();

const mcpServerNamesSchema = z.object({ mcpServers: z.record(z.string(), z.unknown()) });

type GroupEntry = z.infer<typeof groupEntrySchema>;
type Capabilities = Required<z.infer<typeof capabilitiesSchema>>;
type Access = Required<z.infer<typeof accessSchema>>;
type Policies = Required<z.infer<typeof policiesSchema>>;
type ResolvedSettings = { capabilities: Capabilities; access: Access; policies: Policies };

export const HIDDEN_DEFAULTS: ResolvedSettings = {
	capabilities: {
		features: [],
		tool_call_density: { default_density: 'detailed', can_change: true },
		show_all_settings: false,
		advanced_context_explorer: false,
		semantic_layer_mode: null,
		project_sharing: 'inherit',
		share_targets: { include_own_group: true, group_ids: [] },
		mcp: { mode: 'restricted', grants: [] },
		skills: { mode: 'restricted', allowed: [], preloaded: [] },
	},
	access: {
		databases: { mode: 'restricted', strict: true, grants: [], patterns: [] },
		files: { mode: 'restricted', grants: [] },
	},
	policies: { rows: [], columns: [] },
};

export interface NormalizedUserGroupSettings {
	features: UserGroupFeature[];
	toolCallDensityPolicy: ToolCallDensityPolicy;
	showAllSettings: boolean;
	advancedContextExplorer: boolean;
	semanticLayerMode: SemanticLayerMode | null;
	projectSharing: ProjectSharingPermission;
	shareTargets: { includeOwnGroup: boolean; configIds: string[] };
	preloadedSkills: string[];
	databaseAccess: DatabaseContextAccess;
	docsAccess: DocsContextAccess;
	filesAccess: FilesContextAccess;
	mcpAccess: McpAccess;
	skillsAccess: SkillsAccess;
	rowPolicies: UserGroupRowPolicies;
	columnPolicies: UserGroupColumnPolicies;
}

export interface NormalizedConfiguredUserGroup extends NormalizedUserGroupSettings {
	configId: string;
	name: string;
	memberEmails: string[];
	ssoMappings: UserGroupSsoMappings;
}

export interface ProtectedTables {
	columnSecurity: ProjectColumnSecurity;
	rowSecurity: ProjectRowSecurity;
}

export interface NormalizedUserGroupsConfig {
	allUsers: NormalizedUserGroupSettings;
	groups: NormalizedConfiguredUserGroup[];
	/** Null when groups.yaml has no protected_tables section, so the last applied tables stay in place. */
	protectedTables: ProtectedTables | null;
	hash: string;
}

export class GroupsConfigError extends Error {}

export function readGroupsConfig(projectPath: string): NormalizedUserGroupsConfig | null {
	const filename = path.join(projectPath, GROUPS_CONFIG_FILENAME);
	if (!fs.existsSync(filename)) {
		return null;
	}
	return parseGroupsConfig(fs.readFileSync(filename, 'utf8'), filename);
}

export function requireGroupsConfig(projectPath: string): NormalizedUserGroupsConfig {
	const config = readGroupsConfig(projectPath);
	if (!config) {
		throw new GroupsConfigError(`${GROUPS_CONFIG_FILENAME} is required after user groups become code-managed.`);
	}
	return config;
}

export function lintGroupsConfig(projectPath: string, config: NormalizedUserGroupsConfig): void {
	const realProjectPath = fs.realpathSync(projectPath);
	const settings = [
		{ id: ALL_USERS_GROUP_ID, settings: config.allUsers },
		...config.groups.map((group) => ({ id: group.configId, settings: group })),
	];
	const catalog = getDatabaseContextCatalog(realProjectPath, { fresh: true });
	const issues = [
		...findUnknownDatabaseGrants(catalog, settings),
		...findUnknownFileGrants(realProjectPath, settings),
		...findUnknownMcpGrants(realProjectPath, settings),
		...findUnknownSkills(realProjectPath, settings),
		...findColumnPoliciesWithoutAccess(settings),
		...(config.protectedTables
			? [
					...findUnknownProtectedTables(catalog, config.protectedTables),
					...findPoliciesOutsideProtectedTables(config.protectedTables, settings),
				]
			: []),
	];
	if (issues.length > 0) {
		throw new GroupsConfigError(issues.join('\n'));
	}
}

export function lintGroupsFile(projectPath: string): NormalizedUserGroupsConfig {
	const config = requireGroupsConfig(projectPath);
	lintGroupsConfig(projectPath, config);
	return config;
}

export function parseGroupsConfig(source: string, filename = GROUPS_CONFIG_FILENAME): NormalizedUserGroupsConfig {
	let document: unknown;
	try {
		document = parse(source, { maxAliasCount: 100 });
	} catch (error) {
		throw new GroupsConfigError(`${filename}: ${error instanceof Error ? error.message : 'Invalid YAML.'}`);
	}
	const result = fileSchema.safeParse(document);
	if (!result.success) {
		throw new GroupsConfigError(formatSchemaIssues(result.error, document));
	}
	return normalizeGroupsConfig(result.data.groups, toProtectedTables(result.data.protected_tables));
}

export function deriveConfigId(name: string): string {
	const slug = name
		.normalize('NFKD')
		.replaceAll(/[\u0300-\u036f]/g, '')
		.toLowerCase()
		.replaceAll(/[^a-z0-9]+/g, '_')
		.replaceAll(/^_+|_+$/g, '')
		.slice(0, 70);
	if (!slug) {
		return 'group';
	}
	return /^[a-z]/.test(slug) ? slug : `group_${slug}`;
}

export function assignConfigIds(
	groups: ReadonlyArray<{ id: string; name: string; configId?: string | null; createdAt: Date }>,
): Map<string, string> {
	const assigned = new Map<string, string>();
	const used = new Set([DEFAULT_GROUP_ID, ALL_USERS_GROUP_ID]);
	for (const group of groups) {
		if (group.configId) {
			assigned.set(group.id, group.configId);
			used.add(group.configId);
		}
	}
	for (const group of [...groups]
		.filter((candidate) => !candidate.configId)
		.sort(
			(left, right) => left.createdAt.getTime() - right.createdAt.getTime() || left.id.localeCompare(right.id),
		)) {
		const base = deriveConfigId(group.name);
		let candidate = base;
		for (let suffix = 2; used.has(candidate); suffix++) {
			candidate = `${base.slice(0, 75 - String(suffix).length)}_${suffix}`;
		}
		assigned.set(group.id, candidate);
		used.add(candidate);
	}
	return assigned;
}

export function toSnakeCase(value: string): string {
	return value.replaceAll('-', '_').replaceAll(/[A-Z]/g, (letter) => `_${letter.toLowerCase()}`);
}

function normalizeGroupsConfig(
	entries: GroupEntry[],
	protectedTables: ProtectedTables | null,
): NormalizedUserGroupsConfig {
	const issues: string[] = [];
	const seen = new Set<string>();
	for (const entry of entries) {
		if (seen.has(entry.id)) {
			issues.push(`Duplicate group id "${entry.id}".`);
		}
		seen.add(entry.id);
	}
	const defaults = entries.find((entry) => entry.id === DEFAULT_GROUP_ID);
	const allUsers = entries.find((entry) => entry.id === ALL_USERS_GROUP_ID);
	if (!allUsers) {
		issues.push(`The "${ALL_USERS_GROUP_ID}" group is required.`);
	}
	for (const reserved of [defaults, allUsers]) {
		if (
			reserved &&
			[reserved.name, reserved.list_of_emails, reserved.sso_groups].some((value) => value !== undefined)
		) {
			issues.push(`"${reserved.id}" cannot declare name, list_of_emails or sso_groups.`);
		}
	}
	const customEntries = entries.filter((entry) => entry !== defaults && entry !== allUsers);
	issues.push(...findDuplicateNames(customEntries));
	const customIds = new Set(customEntries.map((entry) => entry.id));
	const resolve = (entry: GroupEntry | undefined, inheritedSkills?: Capabilities['skills']) => {
		const settings = resolveSettings(entry, defaults);
		issues.push(...validateResolvedSettings(entry?.id ?? ALL_USERS_GROUP_ID, settings, customIds, inheritedSkills));
		return settings;
	};
	const allUsersSettings = resolve(allUsers);
	const groups = customEntries
		.map((entry) => ({
			configId: entry.id,
			name: entry.name ?? entry.id,
			memberEmails: uniqueSorted(entry.list_of_emails ?? []),
			ssoMappings: toSsoMappings(entry.sso_groups),
			...toNormalizedSettings(resolve(entry, allUsersSettings.capabilities.skills)),
		}))
		.sort((left, right) => left.configId.localeCompare(right.configId));
	if (issues.length > 0) {
		throw new GroupsConfigError(issues.join('\n'));
	}
	const normalized = {
		allUsers: toNormalizedSettings(allUsersSettings),
		groups,
		...(protectedTables && { protectedTables }),
	};
	return {
		...normalized,
		protectedTables,
		hash: createHash('sha256').update(JSON.stringify(normalized)).digest('hex'),
	};
}

function toProtectedTables(section: z.infer<typeof protectedTablesSchema> | null | undefined): ProtectedTables | null {
	if (!section) {
		return null;
	}
	return {
		columnSecurity: normalizeProjectColumnSecurity({
			version: 1,
			tables: section.columns.map(({ database_type: databaseType, hidden_columns, ...table }) => ({
				...table,
				databaseType,
				restrictedColumns: hidden_columns,
			})),
		}),
		rowSecurity: normalizeProjectRowSecurity({
			version: 1,
			tables: section.rows.map(({ database_type: databaseType, filter_columns, ...table }) => ({
				...table,
				databaseType,
				constraintColumns: filter_columns,
			})),
		}),
	};
}

function formatSchemaIssues(error: z.ZodError, document: unknown): string {
	const groups = (document as { groups?: unknown } | null)?.groups;
	return error.issues
		.map((issue) => {
			const [section, index, ...rest] = issue.path;
			const id =
				section === 'groups' && Array.isArray(groups) && typeof index === 'number'
					? (groups[index] as { id?: unknown } | null)?.id
					: undefined;
			const location = typeof id === 'string' ? `"${id}": ${rest.join('.')}` : issue.path.join('.');
			return location ? `${location}: ${issue.message}` : issue.message;
		})
		.join('\n');
}

function findDuplicateNames(entries: GroupEntry[]): string[] {
	const ownerByName = new Map([[DEFAULT_USER_GROUP_NAME, ALL_USERS_GROUP_ID]]);
	return entries.flatMap((entry) => {
		const name = entry.name ?? entry.id;
		const owner = ownerByName.get(name);
		ownerByName.set(name, entry.id);
		return owner ? [`"${entry.id}": name "${name}" is already used by "${owner}".`] : [];
	});
}

function resolveSettings(entry: GroupEntry | undefined, defaults: GroupEntry | undefined): ResolvedSettings {
	return {
		capabilities: { ...HIDDEN_DEFAULTS.capabilities, ...defaults?.capabilities, ...entry?.capabilities },
		access: { ...HIDDEN_DEFAULTS.access, ...defaults?.access, ...entry?.access },
		policies: { ...HIDDEN_DEFAULTS.policies, ...defaults?.policies, ...entry?.policies },
	};
}

function validateResolvedSettings(
	id: string,
	settings: ResolvedSettings,
	customIds: ReadonlySet<string>,
	inheritedSkills?: Capabilities['skills'],
): string[] {
	const issues: string[] = [];
	for (const target of settings.capabilities.share_targets.group_ids) {
		if (target === id) {
			issues.push(`"${id}": capabilities.share_targets.group_ids cannot include the group itself.`);
		} else if (!customIds.has(target)) {
			issues.push(`"${id}": capabilities.share_targets.group_ids references unknown group "${target}".`);
		}
	}
	const skills = settings.capabilities.skills;
	if (skills.mode === 'restricted' && inheritedSkills?.mode !== 'all') {
		const allowed = new Set([...skills.allowed, ...(inheritedSkills?.allowed ?? [])]);
		for (const skill of skills.preloaded.filter((name) => !allowed.has(name))) {
			issues.push(
				`"${id}": preloaded skill "${skill}" must be in capabilities.skills.allowed or granted by "${ALL_USERS_GROUP_ID}".`,
			);
		}
	}
	const files = settings.access.files;
	if (files.mode === 'restricted') {
		for (const grant of files.grants) {
			if (grant.path === 'databases' || grant.path.startsWith('databases/')) {
				issues.push(`"${id}": grant databases through access.databases, not access.files (${grant.path}).`);
			}
		}
	}
	for (const grant of files.mode === 'all' ? (files.docs_grants ?? []) : []) {
		if (!grant.path.startsWith(DOCS_PREFIX)) {
			issues.push(`"${id}": access.files.docs_grants only accepts paths under docs/ (${grant.path}).`);
		}
	}
	return issues;
}

function toNormalizedSettings({ capabilities, access, policies }: ResolvedSettings): NormalizedUserGroupSettings {
	const skills = capabilities.skills;
	return {
		features: uniqueSorted(capabilities.features.map((feature) => FEATURE_IDS.get(feature)!)),
		toolCallDensityPolicy: {
			defaultDensity: capabilities.tool_call_density.default_density,
			canChange: capabilities.tool_call_density.can_change,
		},
		showAllSettings: capabilities.show_all_settings,
		advancedContextExplorer: capabilities.advanced_context_explorer,
		semanticLayerMode: capabilities.semantic_layer_mode,
		projectSharing: capabilities.project_sharing,
		shareTargets: {
			includeOwnGroup: capabilities.share_targets.include_own_group,
			configIds: uniqueSorted(capabilities.share_targets.group_ids),
		},
		preloadedSkills: [...new Set(skills.preloaded)],
		databaseAccess: normalizeDatabaseContextAccess(toDatabaseAccess(access.databases)),
		...splitFileAccess(access.files),
		mcpAccess: normalizeMcpAccess(capabilities.mcp),
		skillsAccess: normalizeSkillsAccess(
			skills.mode === 'all' ? { mode: 'all' } : { mode: 'restricted', skills: skills.allowed },
		),
		rowPolicies: normalizeUserGroupRowPolicies(toRowPolicies(policies.rows)),
		columnPolicies: normalizeUserGroupColumnPolicies({
			version: 1,
			policies: policies.columns.map(
				({ database_type: databaseType, granted_columns: grantedColumns, ...table }) => ({
					...table,
					databaseType,
					grantedColumns,
				}),
			),
		}),
	};
}

function toDatabaseAccess(access: Access['databases']): DatabaseContextAccess {
	if (access.mode === 'all') {
		return access;
	}
	return {
		...access,
		grants: access.grants.map(({ database_type: databaseType, ...grant }) => ({ ...grant, databaseType })),
	};
}

function splitFileAccess(access: Access['files']): { docsAccess: DocsContextAccess; filesAccess: FilesContextAccess } {
	if (access.mode === 'all') {
		return {
			docsAccess: access.docs_grants
				? normalizeFileTreeAccess({ mode: 'restricted', grants: access.docs_grants.map(toDocsGrant) })
				: { mode: 'all' },
			filesAccess: { mode: 'all' },
		};
	}
	const docsGrants: FileTreeGrant[] = [];
	const fileGrants: FileTreeGrant[] = [];
	let allDocs = false;
	for (const grant of access.grants) {
		if (grant.kind === 'folder' && grant.path === 'docs') {
			allDocs = true;
		} else if (grant.path.startsWith(DOCS_PREFIX)) {
			docsGrants.push(toDocsGrant(grant));
		} else {
			fileGrants.push(grant);
		}
	}
	return {
		docsAccess: allDocs ? { mode: 'all' } : normalizeFileTreeAccess({ mode: 'restricted', grants: docsGrants }),
		filesAccess: normalizeFileTreeAccess({ mode: 'restricted', grants: fileGrants }),
	};
}

function toDocsGrant(grant: FileTreeGrant): FileTreeGrant {
	return { kind: grant.kind, path: grant.path.slice(DOCS_PREFIX.length) };
}

function toRowPolicies(rows: Policies['rows']): UserGroupRowPolicies {
	return {
		version: 1,
		policies: rows.map((row) => {
			const { database_type: databaseType, ...policy } = row;
			if (policy.access === 'full' || policy.mode === 'sql') {
				return { ...policy, databaseType };
			}
			return {
				...policy,
				databaseType,
				conditions: policy.conditions.map((condition) => ({
					column: condition.column,
					operator: ROW_OPERATOR_IDS.get(condition.operator)!,
					...('attribute' in condition ? { attribute: condition.attribute } : {}),
					...('value' in condition ? { value: condition.value } : {}),
					...('values' in condition ? { value: condition.values.join(',') } : {}),
				})),
			};
		}),
	};
}

function toSsoMappings(ssoGroups: GroupEntry['sso_groups']): UserGroupSsoMappings {
	return normalizeUserGroupSsoMappings({
		version: 1,
		providers: { oidc: ssoGroups?.oidc ?? [], microsoft: ssoGroups?.microsoft ?? [] },
		defaultProjectRole: ssoGroups?.default_project_role ?? null,
	});
}

function tableKey(table: { database_type: string; database: string; schema: string; table: string }): string {
	return [table.database_type.toLowerCase(), table.database, table.schema, table.table].join('\0');
}

function hasUniqueTables(tables: Parameters<typeof tableKey>[0][]): boolean {
	return new Set(tables.map(tableKey)).size === tables.length;
}

function snakeCaseAll<T extends string>(values: readonly T[]): [string, ...string[]] {
	return values.map(toSnakeCase) as [string, ...string[]];
}

function uniqueSorted<T extends string>(values: readonly T[]): T[] {
	return [...new Set(values)].sort((left, right) => left.localeCompare(right));
}

type NamedSettings = { id: string; settings: NormalizedUserGroupSettings };

function findUnknownDatabaseGrants(catalog: DatabaseContextCatalog, groups: NamedSettings[]): string[] {
	return groups.flatMap(({ id, settings }) =>
		settings.databaseAccess.mode === 'all'
			? []
			: settings.databaseAccess.grants
					.filter(
						(grant) =>
							!catalog.objects.some(
								(object) =>
									object.databaseType === grant.databaseType &&
									object.database === grant.database &&
									object.schema === grant.schema &&
									(grant.kind === 'schema' || object.table === grant.table),
							),
					)
					.map(
						(grant) =>
							`"${id}": unknown ${grant.kind} ${[
								grant.databaseType,
								grant.database,
								grant.schema,
								grant.kind === 'table' ? grant.table : null,
							]
								.filter(Boolean)
								.join('.')} in access.databases. Run nao sync first.`,
					),
	);
}

function findColumnPoliciesWithoutAccess(groups: NamedSettings[]): string[] {
	return groups.flatMap(({ id, settings }) =>
		settings.columnPolicies.policies
			.filter((policy) => !isDatabaseContextTableGranted(settings.databaseAccess, policy))
			.map(
				(policy) => `"${id}": policies.columns on ${formatTable(policy)} needs that table in access.databases.`,
			),
	);
}

function findUnknownProtectedTables(catalog: DatabaseContextCatalog, protectedTables: ProtectedTables): string[] {
	return [
		...protectedTables.rowSecurity.tables.map((table) => ({
			section: 'protected_tables.rows',
			table,
			columns: table.constraintColumns,
		})),
		...protectedTables.columnSecurity.tables.map((table) => ({
			section: 'protected_tables.columns',
			table,
			columns: table.restrictedColumns,
		})),
	].flatMap(({ section, table, columns }) => {
		const object = catalog.objects.find(
			(candidate) => columnSecurityTableKey(candidate) === columnSecurityTableKey(table),
		);
		if (!object) {
			return [`${section}: unknown table ${formatTable(table)}. Run nao sync first.`];
		}
		const known = new Set(object.columns);
		return columns
			.filter((column) => !known.has(column))
			.map((column) => `${section}: unknown column ${column} on ${formatTable(table)}.`);
	});
}

function findPoliciesOutsideProtectedTables(protectedTables: ProtectedTables, groups: NamedSettings[]): string[] {
	const hiddenColumns = new Map(
		protectedTables.columnSecurity.tables.map((table) => [columnSecurityTableKey(table), table.restrictedColumns]),
	);
	const constraintColumns = new Map(
		protectedTables.rowSecurity.tables.map((table) => [columnSecurityTableKey(table), table.constraintColumns]),
	);
	return groups.flatMap(({ id, settings }) => [
		...settings.columnPolicies.policies.flatMap((policy) => {
			const hidden = hiddenColumns.get(columnSecurityTableKey(policy));
			if (!hidden) {
				return [
					`"${id}": policies.columns on ${formatTable(policy)} needs that table in protected_tables.columns.`,
				];
			}
			return policy.grantedColumns
				.filter((column) => !hidden.includes(column))
				.map(
					(column) => `"${id}": granted column ${column} on ${formatTable(policy)} is not in hidden_columns.`,
				);
		}),
		...settings.rowPolicies.policies.flatMap((policy) => {
			const allowed = constraintColumns.get(columnSecurityTableKey(policy));
			if (!allowed) {
				return [`"${id}": policies.rows on ${formatTable(policy)} needs that table in protected_tables.rows.`];
			}
			const conditions = policy.access === 'predicate' && policy.mode === 'guided' ? policy.conditions : [];
			return conditions
				.filter((condition) => !allowed.includes(condition.column))
				.map(
					(condition) =>
						`"${id}": row condition on ${condition.column} in ${formatTable(policy)} is not in filter_columns.`,
				);
		}),
	]);
}

function formatTable(table: { databaseType: string; database: string; schema: string; table: string }): string {
	return [table.databaseType, table.database, table.schema, table.table].join('.');
}

function findUnknownFileGrants(projectPath: string, groups: NamedSettings[]): string[] {
	const known = new Set([
		...getDocsContextCatalog(projectPath).entries.map((entry) => `${entry.kind}:docs/${entry.path}`),
		...getFilesContextCatalog(projectPath).entries.map((entry) => `${entry.kind}:${entry.path}`),
	]);
	return groups.flatMap(({ id, settings }) =>
		[
			...(settings.docsAccess.mode === 'all'
				? []
				: settings.docsAccess.grants.map((grant) => ({ kind: grant.kind, path: `docs/${grant.path}` }))),
			...(settings.filesAccess.mode === 'all' ? [] : settings.filesAccess.grants),
		]
			.filter((grant) => !known.has(`${grant.kind}:${grant.path}`))
			.map((grant) => `"${id}": unknown ${grant.kind} ${grant.path} in access.files.`),
	);
}

/** Tool names are only known once the server has been discovered at runtime, so only server names are checked. */
function findUnknownMcpGrants(projectPath: string, groups: NamedSettings[]): string[] {
	const servers = listMcpServerNames(projectPath);
	return groups.flatMap(({ id, settings }) =>
		settings.mcpAccess.mode === 'all'
			? []
			: settings.mcpAccess.grants
					.filter((grant) => !servers.has(grant.server))
					.map((grant) => `"${id}": unknown MCP server ${grant.server} in ${MCP_CONFIG_PATH}.`),
	);
}

function listMcpServerNames(projectPath: string): Set<string> {
	try {
		const result = mcpServerNamesSchema.safeParse(
			JSON.parse(fs.readFileSync(path.join(projectPath, MCP_CONFIG_PATH), 'utf8')),
		);
		return new Set(result.success ? Object.keys(result.data.mcpServers) : []);
	} catch {
		return new Set();
	}
}

function findUnknownSkills(projectPath: string, groups: NamedSettings[]): string[] {
	const known = listProjectSkillNames(projectPath);
	return groups.flatMap(({ id, settings }) =>
		[
			...new Set([
				...settings.preloadedSkills,
				...(settings.skillsAccess.mode === 'restricted' ? settings.skillsAccess.skills : []),
			]),
		]
			.filter((skill) => !known.has(skill))
			.map((skill) => `"${id}": unknown skill ${skill}.`),
	);
}

function listProjectSkillNames(projectPath: string): Set<string> {
	const skillsPath = path.join(projectPath, 'agent', 'skills');
	if (!fs.existsSync(skillsPath) || !fs.statSync(skillsPath).isDirectory()) {
		return new Set();
	}
	const realProjectPath = fs.realpathSync(projectPath);
	const realSkillsPath = fs.realpathSync(skillsPath);
	return new Set(
		fs
			.readdirSync(skillsPath)
			.filter((filename) => filename.endsWith('.md'))
			.flatMap((filename) => {
				try {
					const filenameWithoutExtension = filename.slice(0, -3);
					const skillPath = fs.realpathSync(path.join(skillsPath, filename));
					if (
						!isWithinDirectory(realProjectPath, skillPath) ||
						!isWithinDirectory(realSkillsPath, skillPath) ||
						!fs.statSync(skillPath).isFile()
					) {
						return [];
					}
					const { data } = parseFrontMatter(fs.readFileSync(skillPath, 'utf8'));
					return [String(data.name || filenameWithoutExtension).trim()];
				} catch {
					return [];
				}
			}),
	);
}

function isWithinDirectory(directory: string, target: string): boolean {
	const relativePath = path.relative(directory, target);
	return relativePath !== '' && !relativePath.startsWith('..') && !path.isAbsolute(relativePath);
}
