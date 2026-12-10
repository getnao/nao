import { forceCollide, forceLink, forceManyBody, forceSimulation, forceX, forceY } from 'd3-force';
import { CONTEXT_GRAPH_TABLE_SOURCES, countGraphUsage, tableSource } from '@nao/shared/context-editor';
import type { inferRouterOutputs } from '@trpc/server';
import type { ContextGraphLens, ContextGraphTableSource, ContextGraphUsageSignal } from '@nao/shared/context-editor';
import type { SimulationLinkDatum, SimulationNodeDatum } from 'd3-force';

import type { TrpcRouter } from '@nao/backend/trpc';

type RouterOutputs = inferRouterOutputs<TrpcRouter>;
export type ContextGraphState = RouterOutputs['contextExplorer']['getGraph'];
export type ContextGraphData = NonNullable<ContextGraphState['graph']>;
export type ContextGraphNode = ContextGraphData['nodes'][number];
export type ContextGraphEdge = ContextGraphData['edges'][number];
export type ContextGraphEdgeKind = ContextGraphEdge['kind'];

export type {
	ContextGraphColorMode,
	ContextGraphLens,
	ContextGraphTableSource,
	ContextGraphUsageSignal,
} from '@nao/shared/context-editor';

export interface PlacedNode extends ContextGraphNode {
	x: number;
	y: number;
	radius: number;
	degree: number;
}

export interface PlacedEdge {
	edge: ContextGraphEdge;
	source: PlacedNode;
	target: PlacedNode;
}

export interface GraphLayout {
	nodes: PlacedNode[];
	edges: PlacedEdge[];
	bounds: { x: number; y: number; width: number; height: number };
}

const LENS_EDGES: Record<ContextGraphLens, ContextGraphEdgeKind[]> = {
	tables: ['ref', 'mention'],
	files: ['path', 'pattern', 'name', 'bundles', 'contains'],
	all: ['ref', 'mention', 'uses', 'defines', 'path', 'pattern', 'name', 'bundles', 'contains'],
};

/** Sequential blue steps of the reference data-viz palette, light surface first. */
const USAGE_RAMP_LIGHT = ['#b6d5f8', '#84b9f3', '#519ced', '#257de0', '#1b64be', '#1757ac', '#0e3d7e'];
const USAGE_RAMP_DARK = ['#1757ac', '#1b64be', '#2370cd', '#338ced', '#519ced', '#84b9f3', '#cce3fd'];
/** The first three categorical slots, which stay apart for every pair and color vision, light then dark. */
const KIND_COLORS: Record<ContextGraphNode['type'], [string, string]> = {
	table: ['#257de0', '#338ced'],
	file: ['#f47230', '#e76624'],
	folder: ['#00b894', '#00a888'],
};
const EDGE_BEND = 0.12;
const LAYOUT_TICKS = 300;
const LAYOUT_PADDING = 60;
/** Labels are drawn right of their node, so the right edge keeps room for them. */
const LABEL_ROOM = 180;
const LABEL_GAP_PX = 5;
const LABEL_CHAR_PX = 6.2;
const LABEL_HEIGHT_PX = 15;

export const TABLE_GROUPS = CONTEXT_GRAPH_TABLE_SOURCES;
export const FILE_GROUPS = ['touched', 'untouched'] as const;

/** The groups the legend hides nodes by: where a table comes from, and whether the agent touched a file or folder. */
export type GraphNodeGroup = ContextGraphTableSource | (typeof FILE_GROUPS)[number];

export function nodeGroup(node: ContextGraphNode): GraphNodeGroup {
	if (node.type === 'table') {
		return tableSource(node);
	}
	return countGraphUsage(node.usage, 'all') > 0 ? 'touched' : 'untouched';
}

/** The nodes and edges a lens shows: tables, files and folders, or both, without the untouched files and folders nothing links. */
export function selectGraphLens(
	graph: ContextGraphData,
	lens: ContextGraphLens,
	{
		showFolderContents,
		hiddenGroups = [],
		revealedIds = [],
	}: {
		showFolderContents: boolean;
		hiddenGroups?: GraphNodeGroup[];
		/** Nodes to show even when the legend hides their group or nothing links them, like those the chat points at. */
		revealedIds?: string[];
	},
): { nodes: ContextGraphNode[]; edges: ContextGraphEdge[] } {
	const revealed = new Set(revealedIds);
	const isInLens = (node: ContextGraphNode) =>
		(lens === 'all' || (lens === 'tables' ? node.type === 'table' : node.type !== 'table')) &&
		(revealed.has(node.id) || !hiddenGroups.includes(nodeGroup(node)));
	const nodesById = new Map(graph.nodes.filter(isInLens).map((node) => [node.id, node]));
	const edges = graph.edges.filter(
		(edge) =>
			LENS_EDGES[lens].includes(edge.kind) &&
			(showFolderContents || edge.kind !== 'contains') &&
			nodesById.has(edge.source) &&
			nodesById.has(edge.target),
	);
	const linked = new Set(edges.flatMap((edge) => [edge.source, edge.target]));
	return {
		nodes: [...nodesById.values()].filter(
			(node) =>
				node.type === 'table' || nodeGroup(node) === 'touched' || linked.has(node.id) || revealed.has(node.id),
		),
		edges,
	};
}

/** Places the nodes with a force layout, run to rest at once so the graph does not move under the pointer. */
export function layoutGraph(nodes: ContextGraphNode[], edges: ContextGraphEdge[]): GraphLayout {
	const degrees = countDegrees(edges);
	type LayoutNode = PlacedNode & SimulationNodeDatum;
	const placed: LayoutNode[] = nodes.map((node) => {
		const degree = degrees.get(node.id) ?? 0;
		return { ...node, x: 0, y: 0, degree, radius: 4 + Math.sqrt(degree) * 1.6 };
	});
	const links: Array<SimulationLinkDatum<LayoutNode>> = edges.map((edge) => ({ ...edge }));

	forceSimulation(placed)
		.force(
			'link',
			forceLink<LayoutNode, SimulationLinkDatum<LayoutNode>>(links)
				.id((node) => node.id)
				.distance(50),
		)
		.force('charge', forceManyBody().strength(-120))
		.force(
			'collide',
			forceCollide<LayoutNode>((node) => Math.max(node.radius, 10) + 6),
		)
		.force('x', forceX().strength(0.08))
		.force('y', forceY().strength(0.08))
		.stop()
		.tick(LAYOUT_TICKS);

	const nodesById = new Map(placed.map((node) => [node.id, node]));
	return {
		nodes: placed,
		edges: edges.map((edge) => ({
			edge,
			source: nodesById.get(edge.source)!,
			target: nodesById.get(edge.target)!,
		})),
		bounds: boundsOf(placed),
	};
}

export function usageOf(node: ContextGraphNode, signal: ContextGraphUsageSignal): number {
	return countGraphUsage(node.usage, signal);
}

/** The lens to show nodes in: the current one when it shows all of them, else the narrowest that does. */
export function lensShowing(nodeIds: string[], current: ContextGraphLens): ContextGraphLens {
	const hasTables = nodeIds.some((id) => id.startsWith('table:'));
	const hasFiles = nodeIds.some((id) => !id.startsWith('table:'));
	if (current === 'all' || (!hasTables && !hasFiles)) {
		return current;
	}
	if (hasTables && hasFiles) {
		return 'all';
	}
	return hasTables ? 'tables' : 'files';
}

/** Where a usage count sits between 0 and 1 on a log axis, as a few heavy nodes would otherwise wash out the rest. */
export function usageShare(value: number, max: number): number {
	return max > 0 && value > 0 ? Math.log1p(value) / Math.log1p(max) : 0;
}

/** One blue from light to dark, the darkest for the most used; on a dark surface the most used is the brightest. */
export function usageColor(share: number, isDark: boolean): string {
	const ramp = isDark ? USAGE_RAMP_DARK : USAGE_RAMP_LIGHT;
	return ramp[Math.round(share * (ramp.length - 1))];
}

export function nodeKindColor(type: ContextGraphNode['type'], isDark: boolean): string {
	return KIND_COLORS[type][isDark ? 1 : 0];
}

/** A gentle arc from source to target, so edges between the same nodes in both directions stay apart. */
export function edgePath(source: { x: number; y: number }, target: { x: number; y: number }): string {
	const middleX = (source.x + target.x) / 2;
	const middleY = (source.y + target.y) / 2;
	const controlX = middleX + (target.y - source.y) * EDGE_BEND;
	const controlY = middleY - (target.x - source.x) * EDGE_BEND;
	return `M${source.x},${source.y} Q${controlX},${controlY} ${target.x},${target.y}`;
}

/**
 * The labels to draw, most important first, skipping any that would overlap one already placed. Sizes are in screen
 * pixels and scaled to the SVG by `unitsPerPixel`; each label sits right of its node.
 */
export function pickLabels(
	candidates: Array<{ id: string; x: number; y: number; radius: number; label: string; priority: number }>,
	unitsPerPixel: number,
): Set<string> {
	const placed: Array<{ left: number; right: number; top: number; bottom: number }> = [];
	const picked = new Set<string>();
	for (const candidate of [...candidates].sort((left, right) => right.priority - left.priority)) {
		const box = {
			left: candidate.x + (candidate.radius + LABEL_GAP_PX) * unitsPerPixel,
			right:
				candidate.x +
				(candidate.radius + LABEL_GAP_PX + candidate.label.length * LABEL_CHAR_PX) * unitsPerPixel,
			top: candidate.y - (LABEL_HEIGHT_PX / 2) * unitsPerPixel,
			bottom: candidate.y + (LABEL_HEIGHT_PX / 2) * unitsPerPixel,
		};
		const overlaps = placed.some(
			(other) =>
				box.left < other.right && other.left < box.right && box.top < other.bottom && other.top < box.bottom,
		);
		if (!overlaps) {
			placed.push(box);
			picked.add(candidate.id);
		}
	}
	return picked;
}

export function neighbourIds(edges: ContextGraphEdge[], nodeId: string): Set<string> {
	const ids = new Set([nodeId]);
	for (const edge of edges) {
		if (edge.source === nodeId) {
			ids.add(edge.target);
		} else if (edge.target === nodeId) {
			ids.add(edge.source);
		}
	}
	return ids;
}

function countDegrees(edges: ContextGraphEdge[]): Map<string, number> {
	const degrees = new Map<string, number>();
	for (const edge of edges) {
		degrees.set(edge.source, (degrees.get(edge.source) ?? 0) + 1);
		degrees.set(edge.target, (degrees.get(edge.target) ?? 0) + 1);
	}
	return degrees;
}

function boundsOf(nodes: PlacedNode[]): GraphLayout['bounds'] {
	if (!nodes.length) {
		return { x: -LAYOUT_PADDING, y: -LAYOUT_PADDING, width: 2 * LAYOUT_PADDING, height: 2 * LAYOUT_PADDING };
	}
	const xs = nodes.map((node) => node.x);
	const ys = nodes.map((node) => node.y);
	const x = Math.min(...xs) - LAYOUT_PADDING;
	const y = Math.min(...ys) - LAYOUT_PADDING;
	return { x, y, width: Math.max(...xs) + LABEL_ROOM - x, height: Math.max(...ys) + LAYOUT_PADDING - y };
}
