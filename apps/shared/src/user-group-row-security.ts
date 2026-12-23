import { USER_ATTRIBUTE_NAME_PATTERN, type UserAttributeValues } from './user-attributes';
import {
	type DatabaseContextAccess,
	isDatabaseContextTableGranted,
	normalizeDatabaseContextAccess,
} from './user-group-context';

export interface RowSecurityTableIdentity {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
}

export interface SensitiveTableDefinition extends RowSecurityTableIdentity {
	constraintColumns: string[];
}

export interface ProjectRowSecurity {
	version: 1;
	tables: SensitiveTableDefinition[];
}

export const ROW_SECURITY_OPERATORS = [
	'equals',
	'does-not-equal',
	'greater-than',
	'greater-than-or-equal',
	'less-than',
	'less-than-or-equal',
	'is-one-of',
	'is-not-one-of',
	'is-null',
	'is-not-null',
] as const;

export type RowSecurityOperator = (typeof ROW_SECURITY_OPERATORS)[number];

/** A value operator compares the column with either a fixed `value` or the viewer's `attribute`, never both. */
export interface RowSecurityCondition {
	column: string;
	operator: RowSecurityOperator;
	value?: string;
	attribute?: string;
}

/**
 * How attribute references compile: real values for enforcement, `samples` to validate a rule's shape before anyone
 * runs it, and `placeholders` to show the rule to an admin.
 */
export type RowSecurityAttributeMode = UserAttributeValues | 'samples' | 'placeholders';

const USER_ATTRIBUTE_TEMPLATE = /\{\{\s*user\.([a-z][a-z0-9_]{0,62})\s*\}\}/g;
const SAMPLE_ATTRIBUTE_VALUE = 'sample';

export const ROW_SECURITY_COMBINATORS = ['and', 'or'] as const;

export type RowSecurityCombinator = (typeof ROW_SECURITY_COMBINATORS)[number];

export const ROW_SECURITY_MAX_CONDITIONS = 100;
export const ROW_SECURITY_MAX_VALUE_LENGTH = 10_000;
export const ROW_SECURITY_MAX_AGGREGATE_PREDICATE_LENGTH = 1_000_000;

export type UserGroupTablePolicy =
	| (RowSecurityTableIdentity & { access: 'full' })
	| (RowSecurityTableIdentity & {
			access: 'predicate';
			mode: 'guided';
			combinator: RowSecurityCombinator;
			conditions: RowSecurityCondition[];
	  })
	| (RowSecurityTableIdentity & { access: 'predicate'; mode: 'sql'; predicate: string });

export interface UserGroupRowPolicies {
	version: 1;
	policies: UserGroupTablePolicy[];
}

export type WarehouseRowSecurity =
	| { enforced: false }
	| {
			enforced: true;
			tables: Array<
				SensitiveTableDefinition &
					(
						| { access: 'full' }
						| { access: 'predicate'; predicate: string }
						| { access: 'none' }
						| { access: 'blocked'; reason: string }
					)
			>;
	  };

export type StoredProjectRowSecurity = ProjectRowSecurity | Record<string, unknown> | null;
export type StoredUserGroupRowPolicies = UserGroupRowPolicies | Record<string, unknown> | null;

export const EMPTY_PROJECT_ROW_SECURITY: ProjectRowSecurity = { version: 1, tables: [] };
export const EMPTY_USER_GROUP_ROW_POLICIES: UserGroupRowPolicies = { version: 1, policies: [] };

export function normalizeProjectRowSecurity(value: ProjectRowSecurity): ProjectRowSecurity {
	const tables = value.tables.map(normalizeSensitiveTableDefinition);
	assertNoNulls(tables, 'Invalid sensitive table definition.');
	return {
		version: 1,
		tables: deduplicate(tables as SensitiveTableDefinition[], tableKey).sort(compareTables),
	};
}

export function normalizeUserGroupRowPolicies(value: UserGroupRowPolicies): UserGroupRowPolicies {
	const policies = value.policies.map(normalizeTablePolicy);
	assertNoNulls(policies, 'Invalid row policy.');
	return {
		version: 1,
		policies: deduplicate(policies as UserGroupTablePolicy[], tableKey).sort(compareTables),
	};
}

export function filterUserGroupRowPoliciesByDatabaseContext(
	value: UserGroupRowPolicies,
	access: DatabaseContextAccess,
): UserGroupRowPolicies {
	const normalizedAccess = normalizeDatabaseContextAccess(access);
	const policies = deduplicate(
		value.policies.map((policy) => normalizeTablePolicy(policy) ?? policy),
		tableKey,
	).sort(compareTables);
	return {
		version: 1,
		policies: policies.filter((policy) => isDatabaseContextTableGranted(normalizedAccess, policy)),
	};
}

export function filterProjectRowSecurityByDatabaseContext(
	value: ProjectRowSecurity,
	access: DatabaseContextAccess,
): ProjectRowSecurity {
	const normalized = normalizeProjectRowSecurity(value);
	const normalizedAccess = normalizeDatabaseContextAccess(access);
	return {
		version: 1,
		tables: normalized.tables.filter((table) => isDatabaseContextTableGranted(normalizedAccess, table)),
	};
}

export function parseStoredProjectRowSecurity(value: unknown): ProjectRowSecurity {
	if (value === null || value === undefined) {
		return EMPTY_PROJECT_ROW_SECURITY;
	}
	const parsed = parseJson(value);
	if (
		!isRecord(parsed) ||
		!hasOnlyKeys(parsed, ['version', 'tables']) ||
		parsed.version !== 1 ||
		!Array.isArray(parsed.tables)
	) {
		throw new Error('Stored project row security is malformed.');
	}
	return normalizeProjectRowSecurity({ version: 1, tables: parsed.tables as SensitiveTableDefinition[] });
}

export function parseStoredUserGroupRowPolicies(value: unknown): UserGroupRowPolicies {
	if (value === null || value === undefined) {
		return EMPTY_USER_GROUP_ROW_POLICIES;
	}
	const parsed = parseJson(value);
	if (
		!isRecord(parsed) ||
		!hasOnlyKeys(parsed, ['version', 'policies']) ||
		parsed.version !== 1 ||
		!Array.isArray(parsed.policies)
	) {
		throw new Error('Stored user group row policies are malformed.');
	}
	return normalizeUserGroupRowPolicies({
		version: 1,
		policies: parsed.policies
			.filter((policy) => !isLegacyRawPredicatePolicy(policy))
			.map(migrateLegacyGuidedPolicy)
			.map(migrateLegacySqlPolicy) as UserGroupTablePolicy[],
	});
}

export function serializeProjectRowSecurity(value: ProjectRowSecurity): ProjectRowSecurity {
	return normalizeProjectRowSecurity(value);
}

export function serializeUserGroupRowPolicies(value: UserGroupRowPolicies): UserGroupRowPolicies {
	return normalizeUserGroupRowPolicies(value);
}

export function stripRowSecurityWhereClause(value: string): string | null {
	const match = /^\s*where\b([\s\S]*)$/i.exec(value);
	const predicate = match?.[1].trim();
	return predicate ? predicate : null;
}

/** Throws when a condition is invalid or references an attribute without a usable value. */
export function compileRowSecurityConditions(
	conditions: readonly RowSecurityCondition[],
	databaseType: string,
	combinator: RowSecurityCombinator = 'and',
	attributes: RowSecurityAttributeMode = {},
): string {
	const normalized = normalizeConditions(conditions);
	if (normalized === null || !isRowSecurityCombinator(combinator)) {
		throw new Error('Invalid row security conditions.');
	}
	const compiled = normalized.map((condition) => compileCondition(condition, databaseType, attributes));
	if (compiled.some((condition) => condition === null)) {
		throw new Error('A row security condition references a user attribute without a usable value.');
	}
	return `(${compiled.join(` ${combinator.toUpperCase()} `)})`;
}

/** Replaces `{{user.name}}` templates in an SQL rule; `null` when one has no usable value. */
export function substituteRowSecurityTemplates(
	predicate: string,
	databaseType: string,
	attributes: RowSecurityAttributeMode,
): string | null {
	let isResolvable = true;
	const substituted = predicate.replace(USER_ATTRIBUTE_TEMPLATE, (template, name: string) => {
		const values = lookupAttribute(attributes, name);
		if (values === 'placeholder') {
			return template;
		}
		if (values.length === 0) {
			isResolvable = false;
			return template;
		}
		return values.map((value) => compileValue(value, databaseType)).join(', ');
	});
	return isResolvable ? substituted : null;
}

/** Compiles a policy with sample attribute values, to check it against the SQL guard before it is saved. */
export function compileRowPolicySample(policy: Extract<UserGroupTablePolicy, { access: 'predicate' }>): string {
	if (policy.mode === 'guided') {
		return compileRowSecurityConditions(policy.conditions, policy.databaseType, policy.combinator, 'samples');
	}
	const predicate = stripRowSecurityWhereClause(policy.predicate);
	if (predicate === null) {
		throw new Error('Invalid SQL row policy.');
	}
	assertTemplatesOutsideLiterals(predicate, policy.databaseType);
	return substituteRowSecurityTemplates(predicate, policy.databaseType, 'samples')!;
}

export function hasRowSecurityTemplates(predicate: string): boolean {
	return new RegExp(USER_ATTRIBUTE_TEMPLATE.source).test(predicate);
}

/** The attribute names a policy reads, so an admin sees where an attribute is used before removing it. */
export function listRowPolicyAttributes(policy: UserGroupTablePolicy): string[] {
	if (policy.access === 'full') {
		return [];
	}
	if (policy.mode === 'guided') {
		return policy.conditions.flatMap((condition) => (condition.attribute ? [condition.attribute] : []));
	}
	return [...policy.predicate.matchAll(USER_ATTRIBUTE_TEMPLATE)].map((match) => match[1]);
}

export function resolveWarehouseRowSecurity(
	project: ProjectRowSecurity,
	groupPolicies: readonly UserGroupRowPolicies[],
	attributes: UserAttributeValues,
): WarehouseRowSecurity {
	if (project.tables.length === 0) {
		return { enforced: false };
	}
	const policies = groupPolicies.flatMap((group) => group.policies);
	return {
		enforced: true,
		tables: project.tables.map((table) => {
			const matching = policies.filter((policy) => tableKey(policy) === tableKey(table));
			if (matching.some((policy) => policy.access === 'full')) {
				return { ...table, access: 'full' as const };
			}
			const predicates = matching
				.filter(
					(policy): policy is Extract<UserGroupTablePolicy, { access: 'predicate' }> =>
						policy.access === 'predicate',
				)
				.flatMap((policy) => {
					const predicate = compilePolicyPredicate(policy, attributes ?? {});
					return predicate === null ? [] : [predicate];
				});
			const predicate = predicates.join(' OR ');
			if (predicate.length > ROW_SECURITY_MAX_AGGREGATE_PREDICATE_LENGTH) {
				throw new Error('Combined row security predicate is too long.');
			}
			return predicates.length === 0
				? { ...table, access: 'none' as const }
				: {
						...table,
						access: 'predicate' as const,
						predicate,
					};
		}),
	};
}

export function rowSecurityTableKey(table: RowSecurityTableIdentity): string {
	return tableKey(table);
}

/**
 * A policy whose attribute has no value matches nothing: an AND loses the whole policy, an OR only that condition, so
 * a missing attribute can never widen access.
 */
function compilePolicyPredicate(
	policy: Extract<UserGroupTablePolicy, { access: 'predicate' }>,
	attributes: UserAttributeValues,
): string | null {
	if (policy.mode === 'sql') {
		const predicate = stripRowSecurityWhereClause(policy.predicate);
		if (predicate === null) {
			throw new Error('Invalid SQL row policy.');
		}
		const substituted = substituteRowSecurityTemplates(predicate, policy.databaseType, attributes);
		return substituted === null ? null : `(${substituted})`;
	}
	const conditions = normalizeConditions(policy.conditions);
	if (conditions === null || !isRowSecurityCombinator(policy.combinator)) {
		throw new Error('Invalid row security conditions.');
	}
	const compiled = conditions.map((condition) => compileCondition(condition, policy.databaseType, attributes));
	const usable = compiled.filter((condition): condition is string => condition !== null);
	if (usable.length === 0 || (policy.combinator === 'and' && usable.length < compiled.length)) {
		return null;
	}
	return `(${usable.join(` ${policy.combinator.toUpperCase()} `)})`;
}

function normalizeSensitiveTableDefinition(value: unknown): SensitiveTableDefinition | null {
	if (!hasIdentity(value) || !hasOnlyKeys(value, [...IDENTITY_KEYS, 'constraintColumns'])) {
		return null;
	}
	if (!Array.isArray(value.constraintColumns) || value.constraintColumns.length === 0) {
		return null;
	}
	const constraintColumns = normalizeNames(value.constraintColumns);
	if (constraintColumns.length !== value.constraintColumns.length) {
		return null;
	}
	return { ...normalizeIdentity(value), constraintColumns };
}

function normalizeTablePolicy(value: unknown): UserGroupTablePolicy | null {
	if (!hasIdentity(value) || (value.access !== 'full' && value.access !== 'predicate')) {
		return null;
	}
	if (value.access === 'full') {
		return hasOnlyKeys(value, [...IDENTITY_KEYS, 'access'])
			? { ...normalizeIdentity(value), access: 'full' }
			: null;
	}
	if (value.mode === 'guided') {
		if (
			!hasOnlyKeys(value, [...IDENTITY_KEYS, 'access', 'mode', 'combinator', 'conditions']) ||
			typeof value.combinator !== 'string' ||
			!isRowSecurityCombinator(value.combinator) ||
			!Array.isArray(value.conditions)
		) {
			return null;
		}
		const conditions = normalizeConditions(value.conditions);
		return conditions === null
			? null
			: {
					...normalizeIdentity(value),
					access: 'predicate',
					mode: 'guided',
					combinator: value.combinator,
					conditions,
				};
	}
	if (
		value.mode !== 'sql' ||
		!hasOnlyKeys(value, [...IDENTITY_KEYS, 'access', 'mode', 'predicate']) ||
		typeof value.predicate !== 'string'
	) {
		return null;
	}
	const predicate = value.predicate.trim();
	const predicateBody = stripRowSecurityWhereClause(predicate);
	return predicateBody === null || predicate.length > ROW_SECURITY_MAX_VALUE_LENGTH
		? null
		: { ...normalizeIdentity(value), access: 'predicate', mode: 'sql', predicate: `WHERE ${predicateBody}` };
}

function migrateLegacyGuidedPolicy(value: unknown): unknown {
	if (
		hasIdentity(value) &&
		value.access === 'predicate' &&
		hasOnlyKeys(value, [...IDENTITY_KEYS, 'access', 'conditions']) &&
		Array.isArray(value.conditions)
	) {
		return { ...value, mode: 'guided', combinator: 'and' };
	}
	return value;
}

function migrateLegacySqlPolicy(value: unknown): unknown {
	if (
		hasIdentity(value) &&
		value.access === 'predicate' &&
		value.mode === 'sql' &&
		hasOnlyKeys(value, [...IDENTITY_KEYS, 'access', 'mode', 'predicate']) &&
		typeof value.predicate === 'string' &&
		value.predicate.trim().length > 0 &&
		value.predicate.length <= ROW_SECURITY_MAX_VALUE_LENGTH &&
		!hasLeadingWhereKeyword(value.predicate)
	) {
		return { ...value, predicate: `WHERE ${value.predicate.trim()}` };
	}
	return value;
}

function isLegacyRawPredicatePolicy(value: unknown): boolean {
	if (
		!hasIdentity(value) ||
		value.access !== 'predicate' ||
		!hasOnlyKeys(value, [...IDENTITY_KEYS, 'access', 'predicate']) ||
		typeof value.predicate !== 'string'
	) {
		return false;
	}
	const predicate = value.predicate.trim();
	return predicate.length > 0 && predicate.length <= ROW_SECURITY_MAX_VALUE_LENGTH;
}

function hasLeadingWhereKeyword(value: string): boolean {
	return /^\s*where\b/i.test(value);
}

const DECIMAL_LITERAL_REGEX = /^-?(?:0|[1-9]\d*)(?:\.\d+)?$/;
const IDENTITY_KEYS = ['databaseType', 'database', 'schema', 'table'] as const;

function hasIdentity(
	value: unknown,
): value is Record<(typeof IDENTITY_KEYS)[number], string> & Record<string, unknown> {
	return (
		isRecord(value) &&
		IDENTITY_KEYS.every(
			(key) => typeof value[key] === 'string' && value[key].trim().length > 0 && value[key].length <= 255,
		)
	);
}

function normalizeIdentity(value: Record<(typeof IDENTITY_KEYS)[number], string>): RowSecurityTableIdentity {
	return {
		databaseType: value.databaseType.trim().toLowerCase(),
		database: value.database.trim(),
		schema: value.schema.trim(),
		table: value.table.trim(),
	};
}

function normalizeNames(value: unknown[]): string[] {
	if (value.some((item) => typeof item !== 'string' || !item.trim() || item.length > 255)) {
		return [];
	}
	return [...new Set((value as string[]).map((item) => item.trim()))].sort();
}

function normalizeConditions(values: readonly unknown[]): RowSecurityCondition[] | null {
	if (values.length === 0 || values.length > ROW_SECURITY_MAX_CONDITIONS) {
		return null;
	}
	const conditions = values.map(normalizeCondition);
	return conditions.some((condition) => condition === null) ? null : (conditions as RowSecurityCondition[]);
}

function normalizeCondition(value: unknown): RowSecurityCondition | null {
	if (
		!isRecord(value) ||
		!hasOnlyKeys(value, ['column', 'operator', 'value', 'attribute']) ||
		typeof value.column !== 'string' ||
		!value.column.trim() ||
		value.column.length > 255 ||
		typeof value.operator !== 'string' ||
		!isRowSecurityOperator(value.operator)
	) {
		return null;
	}
	const column = value.column.trim();
	if ('attribute' in value) {
		return operatorNeedsValue(value.operator) &&
			!('value' in value) &&
			typeof value.attribute === 'string' &&
			USER_ATTRIBUTE_NAME_PATTERN.test(value.attribute)
			? { column, operator: value.operator, attribute: value.attribute }
			: null;
	}
	if (operatorNeedsValue(value.operator)) {
		if (
			typeof value.value !== 'string' ||
			!value.value.trim() ||
			value.value.length > ROW_SECURITY_MAX_VALUE_LENGTH ||
			(isListOperator(value.operator) && value.value.split(',').some((item) => !item.trim()))
		) {
			return null;
		}
		return { column, operator: value.operator, value: value.value.trim() };
	}
	return 'value' in value ? null : { column, operator: value.operator };
}

function compileCondition(
	condition: RowSecurityCondition,
	databaseType: string,
	attributes: RowSecurityAttributeMode,
): string | null {
	const column = quoteIdentifier(condition.column, databaseType);
	if (condition.operator === 'is-null') {
		return `${column} IS NULL`;
	}
	if (condition.operator === 'is-not-null') {
		return `${column} IS NOT NULL`;
	}
	const operand = resolveOperand(condition, attributes);
	if (operand === null) {
		return null;
	}
	if (operand === 'placeholder') {
		return compilePlaceholder(column, condition.operator, `{{user.${condition.attribute}}}`);
	}
	const literals = operand.map((value) => compileValue(value, databaseType));
	switch (condition.operator) {
		case 'equals':
			return literals.length === 1 ? `${column} = ${literals[0]}` : `${column} IN (${literals.join(', ')})`;
		case 'does-not-equal':
			return literals.length === 1 ? `${column} <> ${literals[0]}` : `${column} NOT IN (${literals.join(', ')})`;
		case 'is-one-of':
			return `${column} IN (${literals.join(', ')})`;
		case 'is-not-one-of':
			return `${column} NOT IN (${literals.join(', ')})`;
		case 'greater-than':
		case 'greater-than-or-equal':
		case 'less-than':
		case 'less-than-or-equal':
			return literals.length === 1
				? `${column} ${PLACEHOLDER_OPERATORS[condition.operator]} ${literals[0]}`
				: null;
	}
}

/** Equality renders as IN so the SQL stays valid when a list attribute resolves to several values. */
function compilePlaceholder(column: string, operator: RowSecurityOperator, template: string): string {
	switch (operator) {
		case 'equals':
		case 'is-one-of':
			return `${column} IN (${template})`;
		case 'does-not-equal':
		case 'is-not-one-of':
			return `${column} NOT IN (${template})`;
		default:
			return `${column} ${PLACEHOLDER_OPERATORS[operator as keyof typeof PLACEHOLDER_OPERATORS]} ${template}`;
	}
}

const PLACEHOLDER_OPERATORS: Record<Exclude<RowSecurityOperator, 'is-null' | 'is-not-null'>, string> = {
	equals: '=',
	'does-not-equal': '<>',
	'greater-than': '>',
	'greater-than-or-equal': '>=',
	'less-than': '<',
	'less-than-or-equal': '<=',
	'is-one-of': 'IN',
	'is-not-one-of': 'NOT IN',
};

/** The raw values a condition compares with; `null` when its attribute has none, so the condition matches nothing. */
function resolveOperand(
	condition: RowSecurityCondition,
	attributes: RowSecurityAttributeMode,
): readonly string[] | 'placeholder' | null {
	if (condition.attribute === undefined) {
		return isListOperator(condition.operator) ? condition.value!.split(',') : [condition.value!];
	}
	const values = lookupAttribute(attributes, condition.attribute);
	if (values === 'placeholder') {
		return 'placeholder';
	}
	return values.length === 0 ? null : values;
}

function assertTemplatesOutsideLiterals(predicate: string, databaseType: string): void {
	const hasBackslashEscapes = BACKSLASH_ESCAPING_DATABASES.has(databaseType.toLowerCase());
	for (const match of predicate.matchAll(USER_ATTRIBUTE_TEMPLATE)) {
		if (findOpenQuote(predicate.slice(0, match.index), hasBackslashEscapes)) {
			throw new Error(`Write ${match[0]} without quotes around it: each value is quoted for you.`);
		}
	}
}

const BACKSLASH_ESCAPING_DATABASES = new Set([
	'bigquery',
	'clickhouse',
	'databricks',
	'mysql',
	'snowflake',
	'starrocks',
]);

/** The quote still open at the end of `sql`; a doubled quote closes and reopens, so it needs no special case. */
function findOpenQuote(sql: string, hasBackslashEscapes: boolean): string | null {
	let openQuote: string | null = null;
	let isEscaped = false;
	for (const character of sql) {
		if (isEscaped) {
			isEscaped = false;
		} else if (openQuote === null && (character === "'" || character === '"' || character === '`')) {
			openQuote = character;
		} else if (character === openQuote) {
			openQuote = null;
		} else if (openQuote !== null && hasBackslashEscapes && character === '\\') {
			isEscaped = true;
		}
	}
	return openQuote;
}

function lookupAttribute(attributes: RowSecurityAttributeMode, name: string): readonly string[] | 'placeholder' {
	if (attributes === 'placeholders') {
		return 'placeholder';
	}
	if (attributes === 'samples') {
		return [SAMPLE_ATTRIBUTE_VALUE];
	}
	return Object.hasOwn(attributes, name) ? attributes[name] : [];
}

/**
 * Numbers render as typed: a round trip through Number() would turn an ID above 2^53 into a neighbouring tenant's ID.
 * Leading zeros, exponents and hex stay quoted, so a zip code like 00501 keeps its zeros.
 */
function compileValue(value: string, databaseType: string): string {
	const normalized = value.trim();
	if (DECIMAL_LITERAL_REGEX.test(normalized)) {
		return normalized;
	}
	if (normalized.toLowerCase() === 'true' || normalized.toLowerCase() === 'false') {
		return normalized.toUpperCase();
	}
	return `'${escapeStringLiteral(normalized, databaseType.toLowerCase())}'`;
}

/** BigQuery and Databricks read `''` as two literals, so their quotes take a backslash; MySQL modes without backslash escapes still read `''`. */
function escapeStringLiteral(value: string, databaseType: string): string {
	if (!BACKSLASH_ESCAPING_DATABASES.has(databaseType)) {
		return value.replaceAll("'", "''");
	}
	const quoteEscape = databaseType === 'bigquery' || databaseType === 'databricks' ? "\\'" : "''";
	return value.replaceAll('\\', '\\\\').replaceAll("'", quoteEscape);
}

function quoteIdentifier(value: string, databaseType: string): string {
	switch (databaseType.toLowerCase()) {
		case 'bigquery':
		case 'databricks':
		case 'mysql':
		case 'starrocks':
			return `\`${value.replaceAll('`', '``')}\``;
		case 'fabric':
		case 'mssql':
			return `[${value.replaceAll(']', ']]')}]`;
		default:
			return `"${value.replaceAll('"', '""')}"`;
	}
}

function operatorNeedsValue(operator: RowSecurityOperator): boolean {
	return operator !== 'is-null' && operator !== 'is-not-null';
}

function isListOperator(operator: RowSecurityOperator): boolean {
	return operator === 'is-one-of' || operator === 'is-not-one-of';
}

function isRowSecurityOperator(value: string): value is RowSecurityOperator {
	return (ROW_SECURITY_OPERATORS as readonly string[]).includes(value);
}

function isRowSecurityCombinator(value: string): value is RowSecurityCombinator {
	return (ROW_SECURITY_COMBINATORS as readonly string[]).includes(value);
}

function deduplicate<T>(values: T[], key: (value: T) => string): T[] {
	return [...new Map(values.map((value) => [key(value), value])).values()];
}

function tableKey(table: RowSecurityTableIdentity): string {
	return [table.databaseType.toLowerCase(), table.database, table.schema, table.table].join('\0');
}

function compareTables(left: RowSecurityTableIdentity, right: RowSecurityTableIdentity): number {
	return tableKey(left).localeCompare(tableKey(right));
}

function assertNoNulls<T>(values: Array<T | null>, message: string): void {
	if (values.some((value) => value === null)) {
		throw new Error(message);
	}
}

function parseJson(value: unknown): unknown {
	if (typeof value !== 'string') {
		return value;
	}
	try {
		return JSON.parse(value);
	} catch {
		throw new Error('Stored row security JSON is malformed.');
	}
}

function hasOnlyKeys(value: Record<string, unknown>, keys: readonly string[]): boolean {
	const allowed = new Set(keys);
	return Object.keys(value).every((key) => allowed.has(key));
}

function isRecord(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}
