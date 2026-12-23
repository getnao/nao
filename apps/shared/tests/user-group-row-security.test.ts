import { describe, expect, it } from 'vitest';

import type { RowSecurityCondition, UserGroupRowPolicies, WarehouseRowSecurity } from '../src/user-group-row-security';
import {
	compileRowPolicySample,
	compileRowSecurityConditions,
	filterProjectRowSecurityByDatabaseContext,
	filterUserGroupRowPoliciesByDatabaseContext,
	listRowPolicyAttributes,
	parseStoredProjectRowSecurity,
	parseStoredUserGroupRowPolicies,
	resolveWarehouseRowSecurity,
	serializeUserGroupRowPolicies,
	stripRowSecurityWhereClause,
} from '../src/user-group-row-security';

const table = {
	databaseType: 'duckdb',
	database: 'sales',
	schema: 'main',
	table: 'orders',
};

describe('user group row security', () => {
	it('filters and normalizes policies for all and explicit Context grants', () => {
		const customers = { ...table, table: 'customers' };
		const policies = {
			version: 1 as const,
			policies: [
				{ ...customers, databaseType: ' DUCKDB ', access: 'full' as const },
				{ ...table, access: 'full' as const },
			],
		};

		expect(filterUserGroupRowPoliciesByDatabaseContext(policies, { mode: 'all', strict: true })).toEqual({
			version: 1,
			policies: [
				{ ...customers, access: 'full' },
				{ ...table, access: 'full' },
			],
		});
		expect(
			filterUserGroupRowPoliciesByDatabaseContext(policies, {
				mode: 'restricted',
				strict: true,
				grants: [{ kind: 'table', ...table }],
				patterns: [],
			}),
		).toEqual({ version: 1, policies: [{ ...table, access: 'full' }] });
		expect(
			filterUserGroupRowPoliciesByDatabaseContext(policies, {
				mode: 'restricted',
				strict: true,
				grants: [
					{
						kind: 'schema',
						databaseType: customers.databaseType,
						database: customers.database,
						schema: customers.schema,
					},
				],
				patterns: [],
			}),
		).toEqual({
			version: 1,
			policies: [
				{ ...customers, access: 'full' },
				{ ...table, access: 'full' },
			],
		});
		expect(
			filterUserGroupRowPoliciesByDatabaseContext(
				{
					version: 1,
					policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: '' }],
				},
				{ mode: 'restricted', strict: true, grants: [], patterns: [] },
			),
		).toEqual({ version: 1, policies: [] });
	});

	it('filters and normalizes protected tables for dynamic Context patterns', () => {
		const customers = { ...table, table: 'customers', constraintColumns: ['tenant_id', ' region '] };
		const orders = { ...table, constraintColumns: ['tenant_id'] };

		expect(
			filterProjectRowSecurityByDatabaseContext(
				{ version: 1, tables: [orders, customers] },
				{ mode: 'restricted', strict: true, grants: [], patterns: ['main.cust*'] },
			),
		).toEqual({
			version: 1,
			tables: [{ ...customers, constraintColumns: ['region', 'tenant_id'] }],
		});
		expect(
			filterProjectRowSecurityByDatabaseContext(
				{ version: 1, tables: [orders] },
				{ mode: 'restricted', strict: true, grants: [], patterns: ['private.*'] },
			),
		).toEqual({ version: 1, tables: [] });
	});

	it('fails closed for malformed persisted security data', () => {
		expect(() =>
			parseStoredProjectRowSecurity({ version: 1, tables: [{ ...table, constraintColumns: [] }] }),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({ version: 1, policies: [{ ...table, access: 'predicate' }] }),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', predicate: ' ' }],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', conditions: [] }],
			}),
		).toThrow();
	});

	it('drops legacy raw predicate policies from persisted data', () => {
		expect(
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', predicate: 'tenant_id = 1' }],
			}),
		).toEqual({ version: 1, policies: [] });
	});

	it('migrates legacy guided policies to explicit guided AND policies', () => {
		expect(
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [
					{
						...table,
						access: 'predicate',
						conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
					},
				],
			}),
		).toEqual({
			version: 1,
			policies: [
				{
					...table,
					access: 'predicate',
					mode: 'guided',
					combinator: 'and',
					conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
				},
			],
		});
	});

	it('preserves full and new policies while dropping legacy raw predicates', () => {
		const customers = { ...table, table: 'customers' };
		const invoices = { ...table, table: 'invoices' };
		const refunds = { ...table, table: 'refunds' };

		expect(
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [
					{ ...table, access: 'predicate', predicate: 'tenant_id = 1' },
					{ ...customers, access: 'full' },
					{
						...invoices,
						access: 'predicate',
						mode: 'guided',
						combinator: 'or',
						conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
					},
					{ ...refunds, access: 'predicate', mode: 'sql', predicate: ' where tenant_id = 9 ' },
				],
			}),
		).toEqual({
			version: 1,
			policies: [
				{ ...customers, access: 'full' },
				{
					...invoices,
					access: 'predicate',
					mode: 'guided',
					combinator: 'or',
					conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
				},
				{ ...refunds, access: 'predicate', mode: 'sql', predicate: 'WHERE tenant_id = 9' },
			],
		});
	});

	it('migrates persisted explicit SQL predicates without WHERE', () => {
		expect(
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'tenant_id = 7' }],
			}),
		).toEqual({
			version: 1,
			policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'WHERE tenant_id = 7' }],
		});
	});

	it('requires explicit canonical predicate modes and rejects unknown keys', () => {
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [
					{
						...table,
						access: 'predicate',
						mode: 'guided',
						conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
					},
				],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [
					{
						...table,
						access: 'predicate',
						mode: 'guided',
						combinator: 'xor',
						conditions: [{ column: 'tenant_id', operator: 'equals', value: '7' }],
					},
				],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'tenant_id = 7', extra: true }],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: ' ' }],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'x'.repeat(10_001) }],
			}),
		).toThrow();
		expect(() =>
			serializeUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'tenant_id = 7' }],
			}),
		).toThrow();
		expect(() =>
			serializeUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'WHERE   ' }],
			}),
		).toThrow();
	});

	it('rejects malformed policies that resemble legacy raw predicates', () => {
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', predicate: 'tenant_id = 1', conditions: [] }],
			}),
		).toThrow();
		expect(() =>
			parseStoredUserGroupRowPolicies({
				version: 1,
				policies: [{ ...table, access: 'predicate', predicate: 'x'.repeat(10_001) }],
			}),
		).toThrow();
	});

	it('compiles conditions with AND by default and safely typed literals', () => {
		expect(
			compileRowSecurityConditions(
				[
					{ column: 'tenant_id', operator: 'equals', value: '7' },
					{ column: 'region', operator: 'does-not-equal', value: "Côte d'Ivoire" },
					{ column: 'active', operator: 'equals', value: 'true' },
				],
				'duckdb',
			),
		).toBe(`("tenant_id" = 7 AND "region" <> 'Côte d''Ivoire' AND "active" = TRUE)`);
		expect(compileRowSecurityConditions([{ column: 'tenant`id', operator: 'equals', value: '7' }], 'mysql')).toBe(
			'(`tenant``id` = 7)',
		);
	});

	it.each([
		{ databaseType: 'mysql', injection: "'north\\\\'' OR 1 = 1 --'", backslash: "'west\\\\coast', 'o''hare'" },
		{ databaseType: 'starrocks', injection: "'north\\\\'' OR 1 = 1 --'", backslash: "'west\\\\coast', 'o''hare'" },
		{ databaseType: 'snowflake', injection: "'north\\\\'' OR 1 = 1 --'", backslash: "'west\\\\coast', 'o''hare'" },
		{ databaseType: 'clickhouse', injection: "'north\\\\'' OR 1 = 1 --'", backslash: "'west\\\\coast', 'o''hare'" },
		{ databaseType: 'bigquery', injection: "'north\\\\\\' OR 1 = 1 --'", backslash: "'west\\\\coast', 'o\\'hare'" },
		{
			databaseType: 'databricks',
			injection: "'north\\\\\\' OR 1 = 1 --'",
			backslash: "'west\\\\coast', 'o\\'hare'",
		},
		{ databaseType: 'postgres', injection: "'north\\'' OR 1 = 1 --'", backslash: "'west\\coast', 'o''hare'" },
	])('escapes quote and backslash payloads for $databaseType literals', ({ databaseType, injection, backslash }) => {
		expect(
			compileRowSecurityConditions(
				[{ column: 'tenant_id', operator: 'equals', value: "north\\' OR 1 = 1 --" }],
				databaseType,
			),
		).toContain(` = ${injection})`);
		expect(
			compileRowSecurityConditions(
				[{ column: 'region', operator: 'is-one-of', value: "west\\coast, o'hare" }],
				databaseType,
			),
		).toContain(` IN (${backslash}))`);
	});

	it.each([
		['9007199254740993', '9007199254740993'],
		['-12.50', '-12.50'],
		['0', '0'],
		['00501', "'00501'"],
		['0x1F', "'0x1F'"],
		['1e3', "'1e3'"],
		['Infinity', "'Infinity'"],
	])('compiles %s exactly as %s', (value, literal) => {
		expect(compileRowSecurityConditions([{ column: 'tenant_id', operator: 'equals', value }], 'duckdb')).toBe(
			`("tenant_id" = ${literal})`,
		);
	});

	it('compiles conditions with an explicit OR combinator', () => {
		expect(
			compileRowSecurityConditions(
				[
					{ column: 'tenant_id', operator: 'equals', value: '7' },
					{ column: 'region', operator: 'equals', value: 'west' },
				],
				'duckdb',
				'or',
			),
		).toBe(`("tenant_id" = 7 OR "region" = 'west')`);
	});

	it('strips only a leading WHERE clause', () => {
		expect(stripRowSecurityWhereClause(" \nwhere region = 'EU' ")).toBe("region = 'EU'");
		expect(stripRowSecurityWhereClause('WHERE')).toBeNull();
		expect(stripRowSecurityWhereClause("region = 'EU'")).toBeNull();
		expect(stripRowSecurityWhereClause("SELECT * FROM orders WHERE region = 'EU'")).toBeNull();
	});

	it('compiles comparison, list, and null operators', () => {
		expect(
			compileRowSecurityConditions(
				[
					{ column: 'score', operator: 'greater-than', value: '1.5' },
					{ column: 'score', operator: 'greater-than-or-equal', value: '2' },
					{ column: 'score', operator: 'less-than', value: '10' },
					{ column: 'score', operator: 'less-than-or-equal', value: '9' },
					{ column: 'region', operator: 'is-one-of', value: 'eu, 2, false' },
					{ column: 'region', operator: 'is-not-one-of', value: "north, o'hare" },
					{ column: 'deleted_at', operator: 'is-null' },
					{ column: 'created_at', operator: 'is-not-null' },
				],
				'duckdb',
			),
		).toBe(
			`("score" > 1.5 AND "score" >= 2 AND "score" < 10 AND "score" <= 9 AND ` +
				`"region" IN ('eu', 2, FALSE) AND "region" NOT IN ('north', 'o''hare') AND ` +
				`"deleted_at" IS NULL AND "created_at" IS NOT NULL)`,
		);
	});

	it('rejects malformed and empty condition values', () => {
		expect(() => compileRowSecurityConditions([], 'duckdb')).toThrow();
		expect(() =>
			compileRowSecurityConditions([{ column: 'tenant_id', operator: 'equals', value: ' ' }], 'duckdb'),
		).toThrow();
		expect(() =>
			compileRowSecurityConditions([{ column: 'tenant_id', operator: 'is-one-of', value: '1, , 2' }], 'duckdb'),
		).toThrow();
		expect(() =>
			compileRowSecurityConditions([{ column: 'tenant_id', operator: 'is-null', value: '1' }], 'duckdb'),
		).toThrow();
	});

	it('uses full access when any applicable group grants it', () => {
		const resolved = resolveWarehouseRowSecurity(
			{ version: 1, tables: [{ ...table, constraintColumns: ['tenant_id'] }] },
			[
				{
					version: 1,
					policies: [
						{
							...table,
							access: 'predicate',
							mode: 'guided',
							combinator: 'and',
							conditions: [{ column: 'tenant_id', operator: 'equals', value: '1' }],
						},
					],
				},
				{ version: 1, policies: [{ ...table, access: 'full' }] },
			],
			{},
		);

		expect(resolved).toEqual({
			enforced: true,
			tables: [{ ...table, constraintColumns: ['tenant_id'], access: 'full' }],
		});
	});

	it('ORs group policies independently of each guided combinator and denies missing policies', () => {
		const secondTable = { ...table, table: 'customers' };
		const resolved = resolveWarehouseRowSecurity(
			{
				version: 1,
				tables: [
					{ ...table, constraintColumns: ['tenant_id'] },
					{ ...secondTable, constraintColumns: ['region'] },
				],
			},
			[
				{
					version: 1,
					policies: [
						{
							...table,
							access: 'predicate',
							mode: 'guided',
							combinator: 'or',
							conditions: [
								{ column: 'tenant_id', operator: 'equals', value: '1' },
								{ column: 'tenant_id', operator: 'equals', value: '2' },
							],
						},
					],
				},
				{
					version: 1,
					policies: [
						{
							...table,
							access: 'predicate',
							mode: 'guided',
							combinator: 'and',
							conditions: [{ column: 'tenant_id', operator: 'greater-than', value: '10' }],
						},
					],
				},
			],
			{},
		);

		expect(resolved).toEqual({
			enforced: true,
			tables: [
				{
					...table,
					constraintColumns: ['tenant_id'],
					access: 'predicate',
					predicate: '("tenant_id" = 1 OR "tenant_id" = 2) OR ("tenant_id" > 10)',
				},
				{ ...secondTable, constraintColumns: ['region'], access: 'none' },
			],
		});
	});

	it('wraps manual SQL predicates and ORs them across groups', () => {
		const resolved = resolveWarehouseRowSecurity(
			{ version: 1, tables: [{ ...table, constraintColumns: ['tenant_id'] }] },
			[
				{
					version: 1,
					policies: [
						{
							...table,
							access: 'predicate',
							mode: 'sql',
							predicate: 'WHERE tenant_id = 1 OR tenant_id = 2',
						},
					],
				},
				{
					version: 1,
					policies: [{ ...table, access: 'predicate', mode: 'sql', predicate: 'WHERE tenant_id > 10' }],
				},
			],
			{},
		);

		expect(resolved).toEqual({
			enforced: true,
			tables: [
				{
					...table,
					constraintColumns: ['tenant_id'],
					access: 'predicate',
					predicate: '(tenant_id = 1 OR tenant_id = 2) OR (tenant_id > 10)',
				},
			],
		});
	});

	it('bounds predicates combined across groups', () => {
		const policy = {
			...table,
			access: 'predicate' as const,
			mode: 'sql' as const,
			predicate: `WHERE tenant_id = '${'x'.repeat(9_870)}'`,
		};
		const project = { version: 1 as const, tables: [{ ...table, constraintColumns: ['tenant_id'] }] };

		expect(() =>
			resolveWarehouseRowSecurity(
				project,
				Array.from({ length: 101 }, () => ({ version: 1 as const, policies: [policy] })),
				{},
			),
		).not.toThrow();
		expect(() =>
			resolveWarehouseRowSecurity(
				project,
				Array.from({ length: 102 }, () => ({ version: 1 as const, policies: [policy] })),
				{},
			),
		).toThrow('Combined row security predicate is too long.');
	});

	const attributeRegistry = {
		version: 1 as const,
		tables: [{ ...table, constraintColumns: ['tenant_id', 'region'] }],
	};
	const guided = (combinator: 'and' | 'or', conditions: RowSecurityCondition[]) => ({
		version: 1 as const,
		policies: [{ ...table, access: 'predicate' as const, mode: 'guided' as const, combinator, conditions }],
	});
	const sql = (predicate: string) => ({
		version: 1 as const,
		policies: [{ ...table, access: 'predicate' as const, mode: 'sql' as const, predicate }],
	});

	it.each([
		{
			name: 'a single attribute value',
			policies: guided('and', [{ column: 'tenant_id', operator: 'equals', attribute: 'company' }]),
			attributes: { company: ['acme'] },
			predicate: `("tenant_id" = 'acme')`,
		},
		{
			name: 'a list attribute on equals',
			policies: guided('and', [{ column: 'region', operator: 'equals', attribute: 'regions' }]),
			attributes: { regions: ['EU', 'US'] },
			predicate: `("region" IN ('EU', 'US'))`,
		},
		{
			name: 'a missing attribute under AND',
			policies: guided('and', [
				{ column: 'tenant_id', operator: 'equals', value: '1' },
				{ column: 'region', operator: 'equals', attribute: 'regions' },
			]),
			attributes: { regions: [] },
			predicate: null,
		},
		{
			name: 'a missing attribute under OR',
			policies: guided('or', [
				{ column: 'tenant_id', operator: 'equals', value: '1' },
				{ column: 'region', operator: 'equals', attribute: 'regions' },
			]),
			attributes: {},
			predicate: '("tenant_id" = 1)',
		},
		{
			name: 'an SQL template',
			policies: sql('WHERE region IN ({{ user.regions }}) AND tenant_id = 1'),
			attributes: { regions: ["EU'; --", 'US'] },
			predicate: `(region IN ('EU''; --', 'US') AND tenant_id = 1)`,
		},
		{
			name: 'an SQL template without a value',
			policies: sql('WHERE region IN ({{user.regions}})'),
			attributes: { regions: [] },
			predicate: null,
		},
	] satisfies Array<{
		name: string;
		policies: UserGroupRowPolicies;
		attributes: Record<string, string[]>;
		predicate: string | null;
	}>)('resolves $name and fails closed without a value', ({ policies, attributes, predicate }) => {
		const [resolved] = expectEnforced(resolveWarehouseRowSecurity(attributeRegistry, [policies], attributes));

		expect(resolved).toMatchObject(predicate === null ? { access: 'none' } : { access: 'predicate', predicate });
	});

	it('compiles attribute conditions with placeholders and samples', () => {
		const conditions: RowSecurityCondition[] = [
			{ column: 'region', operator: 'equals', attribute: 'regions' },
			{ column: 'tenant_id', operator: 'greater-than', attribute: 'tenant' },
		];

		expect(compileRowSecurityConditions(conditions, 'duckdb', 'and', 'placeholders')).toBe(
			'("region" IN ({{user.regions}}) AND "tenant_id" > {{user.tenant}})',
		);
		expect(compileRowPolicySample(guided('and', conditions).policies[0])).toBe(
			`("region" = 'sample' AND "tenant_id" > 'sample')`,
		);
		expect(
			listRowPolicyAttributes(sql('WHERE region IN ({{user.regions}}) OR id = {{user.id}}').policies[0]),
		).toEqual(['regions', 'id']);
	});

	it('accepts a template after a literal holding another kind of quote', () => {
		expect(
			compileRowPolicySample(sql(`WHERE region = 'O"Brien' AND tenant_id = {{user.tenant}}`).policies[0]),
		).toBe(`region = 'O"Brien' AND tenant_id = 'sample'`);
	});

	it.each([
		{ databaseType: 'duckdb', predicate: "WHERE region = '{{user.region}}'" },
		{ databaseType: 'duckdb', predicate: 'WHERE "{{user.region}}" = region' },
		{ databaseType: 'duckdb', predicate: "WHERE region = 'it''s {{user.x}}'" },
		{ databaseType: 'mysql', predicate: "WHERE region = 'it\\'s' OR id = '{{user.x}}'" },
	])('rejects a template inside quotes on $databaseType: $predicate', ({ databaseType, predicate }) => {
		const policy = { ...sql(predicate).policies[0], databaseType };
		expect(() => compileRowPolicySample(policy)).toThrow('without quotes');
	});

	it('reads a backslash as a plain character where the database does', () => {
		expect(compileRowPolicySample(sql("WHERE path = 'C:\\' AND tenant_id = {{user.tenant}}").policies[0])).toBe(
			"path = 'C:\\' AND tenant_id = 'sample'",
		);
	});
});

function expectEnforced(security: WarehouseRowSecurity) {
	if (!security.enforced) {
		throw new Error('Expected enforced row security.');
	}
	return security.tables;
}
