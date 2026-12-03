import { describe, expect, it } from 'vitest';

import type { ContextGraphData } from '@/lib/context-graph';
import {
	layoutGraph,
	lensShowing,
	neighbourIds,
	pickLabels,
	selectGraphLens,
	usageColor,
	usageOf,
	usageShare,
} from '@/lib/context-graph';

const graph: ContextGraphData = {
	nodes: [
		{ id: 'file:/RULES.md', type: 'file', label: 'RULES.md', path: '/RULES.md', group: 'root' },
		{ id: 'folder:/docs/', type: 'folder', label: 'docs/', path: '/docs/', group: 'docs' },
		{ id: 'file:/docs/crm.md', type: 'file', label: 'crm.md', path: '/docs/crm.md', group: 'docs' },
		{ id: 'table:orders', type: 'table', label: 'orders', group: 'other', synced: true },
		{ id: 'table:stg_orders', type: 'table', label: 'stg_orders', group: 'stg', synced: false },
		{ id: 'table:lonely', type: 'table', label: 'lonely', group: 'other', synced: true },
		{
			id: 'file:/used.md',
			type: 'file',
			label: 'used.md',
			path: '/used.md',
			group: 'root',
			usage: { read: 1 },
		},
	],
	edges: [
		{ source: 'file:/RULES.md', target: 'folder:/docs/', kind: 'path' },
		{ source: 'folder:/docs/', target: 'file:/docs/crm.md', kind: 'contains' },
		{ source: 'file:/docs/crm.md', target: 'table:orders', kind: 'uses' },
		{ source: 'table:orders', target: 'table:stg_orders', kind: 'ref' },
	],
};

describe('selectGraphLens', () => {
	it.each([
		{
			lens: 'tables',
			showFolderContents: false,
			nodes: ['table:orders', 'table:stg_orders', 'table:lonely'],
			edges: ['ref'],
		},
		{
			lens: 'tables',
			showFolderContents: false,
			hiddenGroups: ['dbt'],
			nodes: ['table:orders', 'table:lonely'],
			edges: [],
		},
		{
			lens: 'tables',
			showFolderContents: false,
			hiddenGroups: ['dbt'],
			revealedIds: ['table:stg_orders'],
			nodes: ['table:orders', 'table:stg_orders', 'table:lonely'],
			edges: ['ref'],
		},
		{
			lens: 'files',
			showFolderContents: false,
			revealedIds: ['file:/docs/crm.md'],
			nodes: ['file:/RULES.md', 'folder:/docs/', 'file:/docs/crm.md', 'file:/used.md'],
			edges: ['path'],
		},
		{
			lens: 'all',
			showFolderContents: false,
			hiddenGroups: ['untouched'],
			nodes: ['table:orders', 'table:stg_orders', 'table:lonely', 'file:/used.md'],
			edges: ['ref'],
		},
		{
			lens: 'files',
			showFolderContents: false,
			nodes: ['file:/RULES.md', 'folder:/docs/', 'file:/used.md'],
			edges: ['path'],
		},
		{
			lens: 'files',
			showFolderContents: true,
			nodes: ['file:/RULES.md', 'folder:/docs/', 'file:/docs/crm.md', 'file:/used.md'],
			edges: ['path', 'contains'],
		},
		{
			lens: 'all',
			showFolderContents: false,
			nodes: [
				'file:/RULES.md',
				'folder:/docs/',
				'file:/docs/crm.md',
				'table:orders',
				'table:stg_orders',
				'table:lonely',
				'file:/used.md',
			],
			edges: ['path', 'uses', 'ref'],
		},
	] as const)(
		'shows the $lens lens without the untouched files nothing links, hiding $hiddenGroups, revealing $revealedIds',
		({ lens, showFolderContents, nodes, edges, hiddenGroups = [], revealedIds = [] }) => {
			const shown = selectGraphLens(graph, lens, {
				showFolderContents,
				hiddenGroups: [...hiddenGroups],
				revealedIds: [...revealedIds],
			});

			expect(shown.nodes.map((node) => node.id)).toEqual(nodes);
			expect(shown.edges.map((edge) => edge.kind)).toEqual(edges);
		},
	);
});

describe('layoutGraph', () => {
	it('places every node at a finite spot inside the bounds and joins edges to placed nodes', () => {
		const shown = selectGraphLens(graph, 'all', { showFolderContents: true });
		const layout = layoutGraph(shown.nodes, shown.edges);
		const { x, y, width, height } = layout.bounds;

		for (const node of layout.nodes) {
			expect(node.x).toBeGreaterThan(x);
			expect(node.x).toBeLessThan(x + width);
			expect(node.y).toBeGreaterThan(y);
			expect(node.y).toBeLessThan(y + height);
		}
		expect(layout.edges[0].source).toBe(layout.nodes.find((node) => node.id === 'file:/RULES.md'));
		expect(layout.nodes.find((node) => node.id === 'file:/docs/crm.md')?.degree).toBe(2);
	});
});

describe('usageOf', () => {
	const node = { ...graph.nodes[0], usage: { read: 3, list: 1, grep: 2, search: 1, sql: 4, chats: 2 } };

	it.each([
		{ signal: 'all', expected: 11 },
		{ signal: 'read', expected: 4 },
		{ signal: 'grep', expected: 3 },
		{ signal: 'sql', expected: 4 },
		{ signal: 'skill', expected: 0 },
		{ signal: 'chats', expected: 2 },
	] as const)('sums the $signal calls', ({ signal, expected }) => {
		expect(usageOf(node, signal)).toBe(expected);
	});
});

describe('usageShare', () => {
	it.each([
		{ value: 0, max: 100, expected: 0 },
		{ value: 5, max: 0, expected: 0 },
		{ value: 100, max: 100, expected: 1 },
		{ value: 9, max: 99, expected: 0.5 },
	])('places $value of $max at $expected on a log axis', ({ value, max, expected }) => {
		expect(usageShare(value, max)).toBeCloseTo(expected);
	});
});

describe('usageColor', () => {
	it('goes from the lightest blue to the darkest on light, and the other way on dark', () => {
		expect(usageColor(0, false)).toBe('#b6d5f8');
		expect(usageColor(1, false)).toBe('#0e3d7e');
		expect(usageColor(1, true)).toBe('#cce3fd');
	});
});

describe('pickLabels', () => {
	it('keeps the most important of two overlapping labels and any label clear of them', () => {
		const label = (id: string, x: number, y: number, priority: number) => ({
			id,
			x,
			y,
			radius: 4,
			label: 'orders',
			priority,
		});

		expect(pickLabels([label('minor', 0, 0, 1), label('major', 10, 2, 9), label('apart', 0, 40, 0)], 1)).toEqual(
			new Set(['major', 'apart']),
		);
	});
});

describe('lensShowing', () => {
	it.each([
		{ ids: ['table:orders'], current: 'files', expected: 'tables' },
		{ ids: ['table:orders'], current: 'tables', expected: 'tables' },
		{ ids: ['file:/RULES.md', 'folder:/docs/'], current: 'tables', expected: 'files' },
		{ ids: ['table:orders', 'file:/RULES.md'], current: 'tables', expected: 'all' },
		{ ids: ['table:orders'], current: 'all', expected: 'all' },
		{ ids: [], current: 'files', expected: 'files' },
	] as const)('shows $ids in $expected from $current', ({ ids, current, expected }) => {
		expect(lensShowing([...ids], current)).toBe(expected);
	});
});

describe('neighbourIds', () => {
	it('keeps the node and the nodes linked to it either way', () => {
		expect(neighbourIds(graph.edges, 'table:orders')).toEqual(
			new Set(['table:orders', 'file:/docs/crm.md', 'table:stg_orders']),
		);
	});
});
