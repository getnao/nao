import { describe, expect, it } from 'vitest';

import { buildContextGraph, type ContextGraph } from '../../src/utils/context-graph';

const TABLES = 'databases/type=bigquery/database=prod/schema=silver';
const DBT_REPO = 'repos/https:/github.com/acme/dbt';

function graphOf(files: Record<string, string>, filesWithoutText: string[] = []): ContextGraph {
	return buildContextGraph({
		files: [...Object.keys(files), ...filesWithoutText],
		texts: new Map(Object.entries(files)),
		hiddenFromAgent: new Set(['tests/orders.yml']),
	});
}

function edgesFrom(graph: ContextGraph, source: string): string[] {
	return graph.edges.filter((edge) => edge.source === source).map((edge) => `${edge.kind} ${edge.target}`);
}

describe('buildContextGraph', () => {
	it.each([
		{ written: 'see `docs/crm.md`', expected: 'path file:/docs/crm.md' },
		{ written: 'see crm.md', expected: 'path file:/docs/crm.md' },
		{ written: 'see `docs/`', expected: 'path folder:/docs/' },
		{ written: 'one of `metrics/<metric>.md`', expected: 'pattern folder:/semantics/metrics/' },
		{ written: 'any `semantics/metrics/*.md`', expected: 'pattern folder:/semantics/metrics/' },
		{ written: 'the `{STRIPE,OSS}_DECISIONS.md` docs', expected: 'path file:/docs/OSS_DECISIONS.md' },
		{ written: 'the `mrr_usd` metric', expected: 'name file:/semantics/metrics/mrr_usd.md' },
		{ written: 'load the `monthly-active-users` skill', expected: 'name file:/agent/skills/mau.md' },
		{ written: 'follow the `add-tests` skill', expected: 'name file:/.agents/skills/add-tests/SKILL.md' },
		{ written: 'columns in `table=<table>/columns.md`', expected: `pattern folder:/${TABLES}/` },
		{ written: 'read `table=orders/columns.md`', expected: 'path table:orders' },
		{ written: 'query fct_orders', expected: 'uses table:fct_orders' },
		{ written: 'count the `users`', expected: 'uses table:users' },
		{ written: 'run `scripts/backfill.py`', expected: 'path file:/scripts/backfill.py' },
		{ written: 'run the `backfill` script', expected: 'name file:/scripts/backfill.py' },
		{ written: 'count analytics.users', expected: 'uses table:users' },
		{ written: 'one folder per repo, `repos/<name>/`', expected: 'pattern folder:/repos/' },
		{ written: 'docs in `models/**/schema.yml`', expected: `pattern folder:/${DBT_REPO}/models/` },
	])('links a file to what "$written" names', ({ written, expected }) => {
		const graph = graphOf(
			{
				'RULES.md': written,
				'docs/crm.md': '',
				'docs/STRIPE_DECISIONS.md': '',
				'docs/OSS_DECISIONS.md': '',
				'semantics/metrics/mrr_usd.md': '',
				'semantics/metrics/arr.md': '',
				'agent/skills/mau.md': '---\nname: monthly-active-users\n---',
				'.agents/skills/add-tests/SKILL.md': '',
				'.agents/skills/add-semantics/SKILL.md': '',
				'models/fct_orders.sql': '',
				[`${DBT_REPO}/models/marts/finance/schema.yml`]: '',
			},
			[
				`${TABLES}/table=orders/columns.md`,
				`${TABLES}/table=fct_orders/columns.md`,
				`${TABLES}/table=users/columns.md`,
				'scripts/backfill.py',
			],
		);

		expect(edgesFrom(graph, 'file:/RULES.md')).toContain(expected);
	});

	it('reads dbt lineage, table descriptions and model files as table links', () => {
		const graph = graphOf(
			{
				'models/fct_orders.sql':
					"select * from {{ ref('stg_orders') }} join {{ source('shop', 'raw_items') }} join {{ ref('billing', 'stg_invoices', v=2) }}",
			},
			[`${TABLES}/table=fct_orders/description.md`, `${TABLES}/table=fct_orders/preview.md`],
		);
		const withDescription = buildContextGraph({
			files: ['models/fct_orders.sql', `${TABLES}/table=fct_orders/description.md`],
			texts: new Map([
				['models/fct_orders.sql', "{{ ref('stg_orders') }}"],
				[`${TABLES}/table=fct_orders/description.md`, 'Built from stg_orders.'],
			]),
			hiddenFromAgent: new Set(),
		});

		expect(edgesFrom(graph, 'table:fct_orders')).toEqual([
			'ref table:stg_orders',
			'ref table:stg_invoices',
			'ref table:raw_items',
		]);
		expect(edgesFrom(graph, 'file:/models/fct_orders.sql')).toContain('defines table:fct_orders');
		expect(edgesFrom(withDescription, 'table:fct_orders')).toContain('mention table:stg_orders');
		expect(graph.nodes.find((node) => node.id === 'table:fct_orders')).toMatchObject({ synced: true, dbt: true });
		expect(graph.nodes.find((node) => node.id === 'table:stg_orders')).toMatchObject({
			synced: false,
			group: 'stg',
		});
	});

	it('nests the files under the nearest folder a file mentions and flags those hidden from the agent', () => {
		const graph = graphOf({
			'RULES.md': 'see `semantics/` and `metrics/`',
			'semantics/README.md': '',
			'semantics/metrics/arr.md': '',
			'tests/orders.yml': '',
		});

		expect(edgesFrom(graph, 'folder:/semantics/')).toEqual([
			'contains folder:/semantics/metrics/',
			'contains file:/semantics/README.md',
		]);
		expect(edgesFrom(graph, 'folder:/semantics/metrics/')).toEqual(['contains file:/semantics/metrics/arr.md']);
		expect(graph.nodes.find((node) => node.id === 'file:/tests/orders.yml')?.ignored).toBe(true);
	});

	it('shows each skill as one node named after it, linked to the other files of its folder', () => {
		const graph = graphOf({
			'agent/skills/mau.md': '---\nname: monthly-active-users\n---',
			'agent/skills/arr.md': '',
			'.agents/skills/add-tests/SKILL.md': 'Start from `templates/test.yaml`, then see `RULES.md`.',
			'.agents/skills/add-tests/templates/test.yaml': '',
			'.agents/skills/add-tests/reference.md': '---\nname: not-a-skill\n---',
			'RULES.md': '',
		});
		const nodeOf = (id: string) => graph.nodes.find((node) => node.id === id);

		expect(
			['agent/skills/mau.md', 'agent/skills/arr.md', '.agents/skills/add-tests/SKILL.md'].map((file) => {
				const node = nodeOf(`file:/${file}`);
				return [node?.label, node?.skillName];
			}),
		).toEqual([
			['monthly-active-users', 'monthly-active-users'],
			['arr', 'arr'],
			['add-tests', 'add-tests'],
		]);
		expect(nodeOf('file:/.agents/skills/add-tests/reference.md')?.skillName).toBeUndefined();
		expect(edgesFrom(graph, 'file:/.agents/skills/add-tests/SKILL.md').sort()).toEqual([
			'bundles file:/.agents/skills/add-tests/reference.md',
			'path file:/.agents/skills/add-tests/templates/test.yaml',
			'path file:/RULES.md',
		]);
	});

	it('reads a table named by a plain word as prose in Markdown, and as a table in SQL', () => {
		const graph = graphOf(
			{
				'RULES.md': 'Count the users and their data, see `users.md` and `data/`.',
				'models/active.sql': 'select * from users',
			},
			[`${TABLES}/table=users/columns.md`, `${TABLES}/table=data/columns.md`],
		);

		expect(
			graph.edges.filter((edge) => edge.kind === 'uses').map((edge) => `${edge.source} ${edge.target}`),
		).toEqual(['file:/models/active.sql table:users']);
	});

	it('skips a path whose brace sets would expand into too many paths', () => {
		const graph = graphOf({ 'RULES.md': `see \`${'{a,b}'.repeat(30)}.md\``, 'aaa.md': '' });

		expect(edgesFrom(graph, 'file:/RULES.md')).toEqual([]);
	});

	it('ignores names shared by two files and backticks in SQL', () => {
		const graph = graphOf({
			'RULES.md': 'the `arr` skill',
			'agent/skills/arr.md': '',
			'semantics/metrics/arr.md': '',
			'models/orders.sql': 'select `arr` from x',
		});

		expect(graph.edges.filter((edge) => edge.kind === 'name')).toEqual([]);
	});
});
