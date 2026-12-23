import fs from 'node:fs';
import path from 'node:path';

import { describe, expect, it } from 'vitest';

import { GroupsConfigError, lintGroupsConfig, parseGroupsConfig } from '../../src/services/groups-config.service';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const createTemporaryFolder = useTemporaryFolders();

describe('groups config', () => {
	it('parses the complete example', () => {
		const source = fs.readFileSync(path.resolve(import.meta.dirname, '../fixtures/groups.yaml'), 'utf8');

		expect(parseGroupsConfig(source)).toMatchObject({
			groups: [
				{ configId: 'finance', name: 'Finance' },
				{ configId: 'leadership', name: 'Leadership' },
			],
		});
	});

	it.each([
		['requires all_users', 'groups: []', 'The "all_users" group is required.'],
		[
			'rejects names on reserved groups',
			'groups:\n  - id: all_users\n    name: Everyone\n',
			'"all_users" cannot declare name',
		],
		[
			'rejects duplicate ids',
			'groups:\n  - id: all_users\n  - id: finance\n  - id: finance\n',
			'Duplicate group id "finance".',
		],
		[
			'rejects duplicate names',
			'groups:\n  - id: all_users\n  - id: finance\n    name: Team\n  - id: sales\n    name: Team\n',
			'name "Team" is already used',
		],
		[
			'rejects hidden columns on a row-protected table',
			'groups:\n  - id: all_users\nprotected_tables:\n  rows:\n    - { database_type: postgres, database: warehouse, schema: finance, table: invoices, hidden_columns: [amount] }\n',
			'protected_tables.rows.0',
		],
		[
			'rejects budget until groups.yaml manages it',
			'groups:\n  - id: all_users\nbudget: { limit_usd: 10 }\n',
			'Budgets are not managed by groups.yaml yet',
		],
		[
			'rejects docs_grants outside docs',
			'groups:\n  - id: all_users\n    access:\n      files:\n        mode: all\n        docs_grants: [{ kind: folder, path: semantics }]\n',
			'docs_grants only accepts paths under docs/',
		],
		[
			'rejects two row policies on one table',
			`groups:
  - id: all_users
    policies:
      rows:
        - { database_type: postgres, database: warehouse, schema: finance, table: invoices, access: full }
        - { database_type: postgres, database: warehouse, schema: finance, table: invoices, access: predicate, mode: sql, predicate: WHERE amount < 10 }
`,
			'Each table can only have one row policy.',
		],
	])('%s', (_label, source, message) => {
		expect(() => parseGroupsConfig(source)).toThrowError(new RegExp(message.replaceAll('.', '\\.')));
	});

	it('enforces restricted database grants on SQL unless strict is turned off', () => {
		const config = parseGroupsConfig(`
groups:
    - id: all_users
      access:
          databases: { mode: restricted }
    - id: finance
`);

		expect(config.allUsers.databaseAccess).toMatchObject({ mode: 'restricted', strict: true });
		expect(config.groups[0].databaseAccess).toMatchObject({ mode: 'restricted', strict: true });
	});

	it('reads the semantic layer mode and inherits the project mode when it is omitted', () => {
		const config = parseGroupsConfig(`
groups:
    - id: all_users
    - id: finance
      capabilities:
          semantic_layer_mode: exclusive
`);

		expect(config.allUsers.semanticLayerMode).toBeNull();
		expect(config.groups[0].semanticLayerMode).toBe('exclusive');
	});

	it('replaces inherited leaves instead of merging their lists', () => {
		const config = parseGroupsConfig(`
groups:
    - id: default
      capabilities:
          features: [story_creation]
          skills:
              mode: restricted
              allowed: [shared]
              preloaded: []
    - id: all_users
      capabilities:
          features: [automation_creation]
    - id: finance
`);

		expect(config.allUsers.features).toEqual(['automationCreation']);
		expect(config.allUsers.skillsAccess).toEqual({ mode: 'restricted', skills: ['shared'] });
		expect(config.groups[0].features).toEqual(['storyCreation']);
	});

	it.each([
		['granted by all_users', 'shared', true],
		['granted by nobody', 'other', false],
	])('accepts a preloaded skill only when it is granted (%s)', (_label, skill, accepted) => {
		const source = `
groups:
    - id: all_users
      capabilities:
          skills: { mode: restricted, allowed: [shared] }
    - id: finance
      capabilities:
          skills: { mode: restricted, allowed: [], preloaded: [${skill}] }
`;

		if (accepted) {
			expect(parseGroupsConfig(source).groups[0].preloadedSkills).toEqual([skill]);
		} else {
			expect(() => parseGroupsConfig(source)).toThrowError(`preloaded skill "${skill}"`);
		}
	});

	it('keeps preloaded skills in the listed order', () => {
		const config = parseGroupsConfig(`
groups:
    - id: all_users
      capabilities:
          skills: { mode: all, preloaded: [zeta, alpha, zeta] }
`);

		expect(config.allUsers.preloadedSkills).toEqual(['zeta', 'alpha']);
	});

	it('checks MCP grants against mcp.json before any tool spec is generated', () => {
		const projectPath = createTemporaryFolder('groups-config-mcp-');
		fs.mkdirSync(path.join(projectPath, 'agent', 'mcps'), { recursive: true });
		fs.writeFileSync(
			path.join(projectPath, 'agent', 'mcps', 'mcp.json'),
			JSON.stringify({ mcpServers: { warehouse: { url: '${WAREHOUSE_MCP_URL}' } } }),
		);
		const withGrants = (grants: string) =>
			parseGroupsConfig(`
groups:
    - id: all_users
      capabilities:
          mcp: { mode: restricted, grants: ${grants} }
`);

		expect(() =>
			lintGroupsConfig(
				projectPath,
				withGrants('[{ kind: server, server: warehouse }, { kind: tool, server: warehouse, tool: query }]'),
			),
		).not.toThrow();
		expect(() => lintGroupsConfig(projectPath, withGrants('[{ kind: server, server: crm }]'))).toThrowError(
			'unknown MCP server crm',
		);
	});

	it.each([
		['accepts policies on declared protected tables', 'region', 'amount', '{ mode: all }', null],
		[
			'rejects a protected column that was never synced',
			'country',
			'amount',
			'{ mode: all }',
			'unknown column country',
		],
		['rejects a grant outside hidden_columns', 'region', 'region', '{ mode: all }', 'granted column region'],
		['rejects a column grant without table access', 'region', 'amount', '{ mode: restricted }', 'needs that table'],
	])('%s', (_label, constraintColumn, grantedColumn, databaseAccess, message) => {
		const projectPath = createTemporaryFolder('groups-config-protected-');
		const tableFolder = path.join(
			projectPath,
			'databases/type=postgres/database=warehouse/schema=finance/table=invoices',
		);
		fs.mkdirSync(tableFolder, { recursive: true });
		fs.writeFileSync(path.join(tableFolder, 'columns.md'), '- region (string)\n- amount (int)\n');
		const table = 'database_type: postgres, database: warehouse, schema: finance, table: invoices';
		const config = parseGroupsConfig(`
groups:
    - id: all_users
      access:
          databases: ${databaseAccess}
      policies:
          rows:
              - { ${table}, access: predicate, mode: guided, conditions: [{ column: region, operator: equals, value: EMEA }] }
          columns:
              - { ${table}, granted_columns: [${grantedColumn}] }
protected_tables:
    rows:
        - { ${table}, filter_columns: [${constraintColumn}] }
    columns:
        - { ${table}, hidden_columns: [amount] }
`);

		if (message === null) {
			expect(() => lintGroupsConfig(projectPath, config)).not.toThrow();
		} else {
			expect(() => lintGroupsConfig(projectPath, config)).toThrowError(message);
		}
	});

	it.each([
		['region, operator: equals, attribute: region', { column: 'region', operator: 'equals', attribute: 'region' }],
		[
			'region, operator: is_one_of, attribute: regions',
			{ column: 'region', operator: 'is-one-of', attribute: 'regions' },
		],
		['region, operator: equals, attribute: Region', null],
		['region, operator: is_null, attribute: region', null],
	])('reads the row condition { column: %s }', (condition, expected) => {
		const yamlText = `
groups:
    - id: all_users
      policies:
          rows:
              - { database_type: postgres, database: warehouse, schema: finance, table: invoices, access: predicate, mode: guided, conditions: [{ column: ${condition} }] }
`;
		if (expected === null) {
			expect(() => parseGroupsConfig(yamlText)).toThrow(GroupsConfigError);
			return;
		}
		const [policy] = parseGroupsConfig(yamlText).allUsers.rowPolicies.policies;
		expect(policy).toMatchObject({ conditions: [expected] });
	});

	it('reports configuration failures with the dedicated error type', () => {
		expect(() => parseGroupsConfig('groups: nope')).toThrow(GroupsConfigError);
	});
});
