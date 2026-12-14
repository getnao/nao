import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ loadContextGraph: vi.fn() }));

vi.mock('../../src/services/context-graph.service', () => ({ loadContextGraph: mocks.loadContextGraph }));

import { createContextEditorGraphTools } from '../../src/services/context-editor-graph-tools';
import type { ContextGraph } from '../../src/utils/context-graph';
import { createToolContext, executeTool } from '../helpers/tool-context';

const tools = createContextEditorGraphTools();
const context = createToolContext();

const GRAPH: ContextGraph = {
	nodes: [
		{ id: 'file:/RULES.md', type: 'file', label: 'RULES.md', path: '/RULES.md', group: 'root', usage: { read: 9 } },
		{ id: 'file:/docs/crm.md', type: 'file', label: 'crm.md', path: '/docs/crm.md', group: 'docs' },
		{ id: 'table:orders', type: 'table', label: 'orders', group: 'other', synced: true, usage: { sql: 3 } },
		{ id: 'table:stg_orders', type: 'table', label: 'stg_orders', group: 'stg', synced: false },
		{ id: 'table:customers', type: 'table', label: 'customers', group: 'other', synced: true },
	],
	edges: [
		{ source: 'file:/RULES.md', target: 'file:/docs/crm.md', kind: 'path', evidence: 'docs/crm.md' },
		{ source: 'file:/RULES.md', target: 'table:orders', kind: 'uses' },
		{ source: 'table:orders', target: 'table:stg_orders', kind: 'ref' },
	],
};

describe('createContextEditorGraphTools', () => {
	beforeEach(() => {
		mocks.loadContextGraph.mockReset().mockResolvedValue({ graph: GRAPH, usageWindowDays: 30, error: null });
	});

	it.each([
		{ input: {}, names: ['RULES.md', 'orders', 'crm.md', 'customers', 'stg_orders'] },
		{ input: { sort_by: 'links' as const }, names: ['orders', 'RULES.md', 'crm.md', 'stg_orders', 'customers'] },
		{ input: { type: 'table' as const, limit: 2 }, names: ['orders', 'customers'] },
		{ input: { text: 'docs/' }, names: ['crm.md'] },
		{ input: { untouched: true }, names: ['crm.md', 'customers'] },
		{ input: { table_source: 'dbt' as const }, names: ['stg_orders'] },
	])('lists the nodes for $input', async ({ input, names }) => {
		const output = await executeTool(tools.list_graph_nodes, input, context);

		expect(output.nodes.map((node) => node.name)).toEqual(names);
	});

	it('reads the links of a node found by its name', async () => {
		const output = await executeTool(tools.get_graph_node, { node: 'orders' }, context);

		expect(output).toMatchObject({ id: 'table:orders', toolCalls: 3, links: 2, source: 'context' });
		expect(output.linksTo).toEqual([
			{ id: 'table:stg_orders', name: 'stg_orders', type: 'table', kind: 'ref', evidence: null },
		]);
		expect(output.linkedFrom.map((link) => link.id)).toEqual(['file:/RULES.md']);
	});

	it('resolves the nodes to show by id, path or name and reports the others', async () => {
		const output = await executeTool(
			tools.show_in_graph,
			{ highlight: ['table:orders', 'docs/crm.md', 'payments'], select: 'RULES.md', caption: 'Order docs' },
			context,
		);

		expect(output).toEqual({
			change: {
				lens: undefined,
				colorMode: undefined,
				signal: undefined,
				selectedId: 'file:/RULES.md',
				highlightedIds: ['table:orders', 'file:/docs/crm.md'],
				caption: 'Order docs',
			},
			notFound: ['payments'],
		});
	});
});
