import {
	CONTEXT_GRAPH_COLOR_MODES,
	CONTEXT_GRAPH_LENSES,
	CONTEXT_GRAPH_TABLE_SOURCES,
	CONTEXT_GRAPH_USAGE_SIGNALS,
	type ContextGraphTableSource,
	countGraphUsage,
	SHOW_IN_GRAPH_TOOL_NAME,
	type ShowInGraphResult,
	tableSource,
} from '@nao/shared/context-editor';
import { z } from 'zod/v4';

import type { ToolContext } from '../types/tools';
import type { ContextGraph, ContextGraphEdge, ContextGraphNode } from '../utils/context-graph';
import { createTool } from '../utils/tools';
import { loadContextGraph } from './context-graph.service';

interface GraphNodeSummary {
	id: string;
	type: ContextGraphNode['type'];
	name: string;
	path: string | null;
	toolCalls: number;
	chats: number;
	links: number;
	source?: ContextGraphTableSource;
	dbtModel?: boolean;
	hiddenFromAgent?: boolean;
}

interface GraphLink {
	id: string;
	name: string;
	type: ContextGraphNode['type'];
	kind: ContextGraphEdge['kind'];
	evidence: string | null;
}

interface ListGraphNodesOutput {
	nodes: GraphNodeSummary[];
	totalCount: number;
	usageWindowDays: number;
}

interface GraphNodeDetail extends GraphNodeSummary {
	usage: Partial<Record<string, number>>;
	linksTo: GraphLink[];
	linkedFrom: GraphLink[];
}

const DEFAULT_LISTED_NODES = 25;
const MAX_LISTED_NODES = 100;
const MAX_LISTED_LINKS = 50;

const nodeSchema = z
	.string()
	.trim()
	.min(1)
	.max(500)
	.describe(
		'A node: its id from list_graph_nodes, like `table:orders` or `file:/docs/crm.md`, a file path or a table name.',
	);

const listInputSchema = z.object({
	type: z.enum(['table', 'file', 'folder']).optional(),
	table_source: z
		.enum(CONTEXT_GRAPH_TABLE_SOURCES)
		.optional()
		.describe(
			'Only the tables synced into the `context`, those the agent `queried` without them being in the context, the views of nao’s own database queried in admin mode (`app`), or those only inferred from the `dbt` project and never queried.',
		),
	text: z.string().trim().max(200).optional().describe('Only the nodes whose name or path contains this text.'),
	sort_by: z
		.enum(['usage', 'links'])
		.optional()
		.describe('`usage` (default): the most touched by the agent first. `links`: the most connected first.'),
	untouched: z
		.boolean()
		.optional()
		.describe('Only the synced tables and visible files the agent never touched in the usage window.'),
	limit: z.number().int().min(1).max(MAX_LISTED_NODES).optional(),
});

const showInputSchema = z.object({
	highlight: z
		.array(nodeSchema)
		.max(MAX_LISTED_NODES)
		.optional()
		.describe('Nodes to highlight, the rest of the graph fading out. An empty list clears the highlight.'),
	select: nodeSchema
		.optional()
		.describe('A node to select: the graph shows its links and the hub its details, like a click on it.'),
	lens: z
		.enum(CONTEXT_GRAPH_LENSES)
		.optional()
		.describe('Which nodes the graph shows. Left out, it switches only when needed to show the nodes.'),
	color_by: z.enum(CONTEXT_GRAPH_COLOR_MODES).optional(),
	signal: z
		.enum(CONTEXT_GRAPH_USAGE_SIGNALS)
		.optional()
		.describe('The tool calls the usage colors count: all of them, reads, greps, SQL, skill loads or chats.'),
	caption: z
		.string()
		.trim()
		.max(200)
		.optional()
		.describe('A few words on what the highlight shows, above the graph.'),
});

/**
 * Tools giving the Context Hub chat the graph of how the context files and tables name each other, with how often the
 * agent touched each one, and the graph page itself to point things out on, like the user does with clicks.
 */
export function createContextEditorGraphTools() {
	return {
		list_graph_nodes: createTool<z.infer<typeof listInputSchema>, ListGraphNodesOutput>({
			description:
				'List the tables, files and folders of the context graph, with how often the agent touched each in users’ chats and how many links each has, most used first.',
			inputSchema: listInputSchema,
			execute: async (input, context) => {
				const { graph, usageWindowDays } = await loadGraph(context);
				const nodes = listGraphNodes(graph, input);
				return {
					nodes: nodes.slice(0, input.limit ?? DEFAULT_LISTED_NODES),
					totalCount: nodes.length,
					usageWindowDays,
				};
			},
		}),
		get_graph_node: createTool<{ node: string }, GraphNodeDetail>({
			description:
				'Read one node of the context graph: its usage by kind of tool call, and the nodes it links to and is linked from, with why, like a dbt ref, a path written in a file or a table named in a description.',
			inputSchema: z.object({ node: nodeSchema }),
			execute: async ({ node }, context) => {
				const { graph } = await loadGraph(context);
				const found = findGraphNode(graph, node);
				if (!found) {
					throw new Error(`No node "${node}" in the context graph. Find it with list_graph_nodes.`);
				}
				return describeGraphNode(graph, found);
			},
		}),
		[SHOW_IN_GRAPH_TOOL_NAME]: createTool<z.infer<typeof showInputSchema>, ShowInGraphResult>({
			description:
				'Open the context graph beside the chat and point at nodes: highlight some, select one, switch what it shows or how it colors nodes. Use it whenever an answer is about nodes of the graph.',
			inputSchema: showInputSchema,
			execute: async ({ highlight = [], select, lens, color_by, signal, caption }, context) => {
				const { graph } = await loadGraph(context);
				const highlighted = highlight.map((name) => ({ name, node: findGraphNode(graph, name) }));
				const selected = select ? findGraphNode(graph, select) : null;
				return {
					change: {
						lens,
						colorMode: color_by,
						signal,
						selectedId: selected?.id ?? null,
						highlightedIds: highlighted.flatMap(({ node }) => (node ? [node.id] : [])),
						caption: caption ?? null,
					},
					notFound: [
						...highlighted.filter(({ node }) => !node).map(({ name }) => name),
						...(select && !selected ? [select] : []),
					],
				};
			},
		}),
	};
}

async function loadGraph(context: ToolContext): Promise<{ graph: ContextGraph; usageWindowDays: number }> {
	const state = await loadContextGraph(context.projectId, context.projectFolder);
	if (!state.graph) {
		throw new Error(`The context graph could not be built: ${state.error ?? 'unknown error'}.`);
	}
	return { graph: state.graph, usageWindowDays: state.usageWindowDays };
}

function listGraphNodes(graph: ContextGraph, input: z.infer<typeof listInputSchema>): GraphNodeSummary[] {
	const text = input.text?.toLowerCase();
	const sortKey = input.sort_by === 'links' ? 'links' : 'toolCalls';
	const linkCounts = countLinks(graph.edges);
	return graph.nodes
		.filter((node) => !input.type || node.type === input.type)
		.filter((node) => !input.table_source || (node.type === 'table' && tableSource(node) === input.table_source))
		.filter((node) => !text || `${node.label} ${node.path ?? ''}`.toLowerCase().includes(text))
		.filter((node) => !input.untouched || isUntouched(node))
		.map((node) => summarizeNode(node, linkCounts.get(node.id) ?? 0))
		.sort((left, right) => right[sortKey] - left[sortKey] || left.name.localeCompare(right.name));
}

function describeGraphNode(graph: ContextGraph, node: ContextGraphNode): GraphNodeDetail {
	const nodesById = new Map(graph.nodes.map((other) => [other.id, other]));
	const toLink = (otherId: string, edge: ContextGraphEdge): GraphLink[] => {
		const other = nodesById.get(otherId);
		return other
			? [{ id: other.id, name: other.label, type: other.type, kind: edge.kind, evidence: edge.evidence ?? null }]
			: [];
	};
	return {
		...summarizeNode(node, countLinks(graph.edges).get(node.id) ?? 0),
		usage: node.usage ?? {},
		linksTo: graph.edges
			.filter((edge) => edge.source === node.id)
			.flatMap((edge) => toLink(edge.target, edge))
			.slice(0, MAX_LISTED_LINKS),
		linkedFrom: graph.edges
			.filter((edge) => edge.target === node.id)
			.flatMap((edge) => toLink(edge.source, edge))
			.slice(0, MAX_LISTED_LINKS),
	};
}

/** Finds a node by id, path or name, as the agent may write any of them. A name two nodes share finds none. */
function findGraphNode(graph: ContextGraph, reference: string): ContextGraphNode | null {
	const byId = graph.nodes.find((node) => node.id === reference);
	if (byId) {
		return byId;
	}
	const path = `/${reference.replace(/^\/+/, '')}`;
	const byPath = graph.nodes.find((node) => node.path === path || node.path === `${path}/`);
	if (byPath) {
		return byPath;
	}
	const name = reference.toLowerCase();
	const byName = graph.nodes.filter((node) => node.label.toLowerCase() === name);
	return byName.length === 1 ? byName[0] : null;
}

function countLinks(edges: ContextGraphEdge[]): Map<string, number> {
	const counts = new Map<string, number>();
	for (const { source, target } of edges) {
		counts.set(source, (counts.get(source) ?? 0) + 1);
		counts.set(target, (counts.get(target) ?? 0) + 1);
	}
	return counts;
}

function summarizeNode(node: ContextGraphNode, links: number): GraphNodeSummary {
	return {
		id: node.id,
		type: node.type,
		name: node.label,
		path: node.path ?? null,
		toolCalls: countGraphUsage(node.usage, 'all'),
		chats: countGraphUsage(node.usage, 'chats'),
		links,
		...(node.type === 'table' && { source: tableSource(node), dbtModel: Boolean(node.dbt) }),
		...(node.ignored && { hiddenFromAgent: true }),
	};
}

function isUntouched(node: ContextGraphNode): boolean {
	return countGraphUsage(node.usage, 'all') === 0 && !node.ignored && (node.type !== 'table' || Boolean(node.synced));
}
