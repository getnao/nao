import { LOCAL_DATABASE_ID } from '@nao/shared/tools';

import type { ContextToolCall } from '../queries/context-file-reads.queries';
import { ALLOWED_APP_DB_VIEWS } from './app-db-allowlist';
import { type ContextGraph, type ContextGraphNode, type ContextUsageSignal, tableNode } from './context-graph';

export type ContextNodeUsage = Partial<Record<ContextUsageSignal, number>>;

const TABLE_IN_PATH = /table=([A-Za-z0-9_]+)/;
const FROM_OR_JOIN = /\b(distinct\s+)?(?:from|join)\s+([\w$.`"[\]-]+)(\s*\()?/gi;
const RELATION = /[\w$.`"[\]-]+(?![\w$.`"[\]-]|\s*\()(?:\s+(?:as\s+)?\w+)?/.source;
/** The relations after the first of a comma-separated `FROM` list, as in `from orders o, payments p`. */
const COMMA_RELATIONS = new RegExp(String.raw`\bfrom\s+${RELATION}((?:\s*,\s*${RELATION})+)`, 'gi');
const LIST_KEYWORDS = new Set(['lateral', 'unnest', 'table', 'values']);
const FUNCTION_WITH_FROM = /\b(?:extract|substring|trim|overlay)\s*\([^()]*\)/gi;
const CTE_NAME = /\b(\w+)\s+as\s*\(/gi;
const TABLE_NAME = /^[a-z_][a-z0-9_]*$/;
const SYSTEM_SCHEMAS = ['information_schema', 'pg_catalog'];
const APP_VIEWS = new Set<string>(ALLOWED_APP_DB_VIEWS);
/** A result of an earlier `execute_sql` call, which later queries read like a table. */
const QUERY_RESULT = /^query_[0-9a-f]{8}$/;

/** Counts, for each node of the graph, the tool calls that touched it and the chats they came from. */
export function countContextGraphUsage(graph: ContextGraph, calls: ContextToolCall[]): Map<string, ContextNodeUsage> {
	const resolver = new UsageResolver(graph);
	const usage = new Map<string, ContextNodeUsage>();
	const chats = new Map<string, Set<string>>();

	for (const call of calls) {
		for (const [nodeId, signal] of resolver.resolve(call)) {
			const counts = usage.get(nodeId) ?? {};
			counts[signal] = (counts[signal] ?? 0) + 1;
			usage.set(nodeId, counts);
			chats.set(nodeId, (chats.get(nodeId) ?? new Set()).add(call.chatId));
		}
	}
	for (const [nodeId, counts] of usage) {
		counts.chats = chats.get(nodeId)?.size ?? 0;
	}
	return usage;
}

/**
 * Adds a node for each table the agent queried that the context does not have, from the usage counted on the graph,
 * marking the views of nao's own database that admin mode queries.
 */
export function withQueriedTables(graph: ContextGraph, usage: Map<string, ContextNodeUsage>): ContextGraph {
	const known = new Set(graph.nodes.map((node) => node.id));
	const queried = [...usage.keys()].filter((nodeId) => nodeId.startsWith('table:') && !known.has(nodeId)).sort();
	return { nodes: [...graph.nodes, ...queried.map(queriedTableNode)], edges: graph.edges };
}

/** Reads the tables a query reads after `from` or `join`, without its CTEs, table functions and system tables. */
export function findQueriedTables(sql: string): string[] {
	const cteNames = new Set([...sql.matchAll(CTE_NAME)].map((match) => match[1].toLowerCase()));
	const stripped = sql.replace(FUNCTION_WITH_FROM, '');
	const references = [
		...[...stripped.matchAll(FROM_OR_JOIN)].flatMap(([, distinct, reference, parenthesis]) =>
			distinct || parenthesis ? [] : [reference],
		),
		...[...stripped.matchAll(COMMA_RELATIONS)].flatMap(([, list]) =>
			list.split(',').flatMap((relation) => relation.trim().split(/\s+/)[0] || []),
		),
	];
	return [...new Set(references.flatMap((reference) => tableOfReference(reference, cteNames)))];
}

function tableOfReference(reference: string, cteNames: Set<string>): string[] {
	const parts = reference
		.replace(/[`"[\]]/g, '')
		.toLowerCase()
		.split('.');
	const table = parts.at(-1) ?? '';
	const isTable =
		TABLE_NAME.test(table) &&
		!QUERY_RESULT.test(table) &&
		!(LIST_KEYWORDS.has(table) && !/[`"[]/.test(reference)) &&
		!cteNames.has(table) &&
		!parts.some((part) => SYSTEM_SCHEMAS.includes(part));
	return isTable ? [table] : [];
}

function queriedTableNode(nodeId: string): ContextGraphNode {
	const name = nodeId.slice('table:'.length);
	const isAppView = APP_VIEWS.has(name);
	return { ...tableNode(name, false, false), ...(isAppView && { group: 'app', appView: true }) };
}

/** Maps one tool call to the graph nodes it touched: files read or found, folders listed, skills loaded, tables queried. */
class UsageResolver {
	private readonly nodeIdsByPath = new Map<string, string>();
	private readonly tableIds = new Set<string>();
	private readonly tableIdsByLowerName = new Map<string, string>();
	private readonly skillIds = new Map<string, string>();

	constructor(graph: ContextGraph) {
		for (const node of graph.nodes) {
			if (node.type === 'table') {
				this.tableIds.add(node.id);
				this.tableIdsByLowerName.set(node.label.toLowerCase(), node.id);
			} else if (node.path) {
				this.nodeIdsByPath.set(node.path.replace(/\/$/, ''), node.id);
			}
			if (node.skillName) {
				this.skillIds.set(node.skillName, node.id);
			}
		}
	}

	resolve(call: ContextToolCall): Array<[string, ContextUsageSignal]> {
		const input = asRecord(call.toolInput);
		switch (call.toolName) {
			case 'read':
				return this.pathNodes([input.file_path], 'read');
			case 'list':
				return this.pathNodes([input.path], 'list');
			case 'grep':
				return this.pathNodes(listedPaths(call.toolOutput, 'matches'), 'grep');
			case 'search':
				return this.pathNodes(listedPaths(call.toolOutput, 'files'), 'search');
			case 'load_skill': {
				const skillId = typeof input.name === 'string' ? this.skillIds.get(input.name) : undefined;
				return skillId ? [[skillId, 'skill']] : [];
			}
			case 'execute_sql':
				return typeof input.sql_query === 'string'
					? this.queriedTableIds(input.sql_query, input.database_id !== LOCAL_DATABASE_ID).map((tableId) => [
							tableId,
							'sql',
						])
					: [];
			default:
				return [];
		}
	}

	/** The tables a warehouse query reads, so a name in a string, a comment or a column does not count. */
	private queriedTableIds(sql: string, isWarehouse: boolean): string[] {
		if (!isWarehouse) {
			return [];
		}
		return [
			...new Set(findQueriedTables(sql).map((table) => this.tableIdsByLowerName.get(table) ?? `table:${table}`)),
		];
	}

	private pathNodes(paths: unknown[], signal: ContextUsageSignal): Array<[string, ContextUsageSignal]> {
		const nodeIds = new Set(paths.flatMap((agentPath) => this.nodeForPath(agentPath) ?? []));
		return [...nodeIds].map((nodeId) => [nodeId, signal]);
	}

	private nodeForPath(agentPath: unknown): string | null {
		if (typeof agentPath !== 'string') {
			return null;
		}
		const explorerPath = `/${agentPath
			.trim()
			.replace(/^\.?\/+/, '')
			.replace(/\/+$/, '')}`;
		const nodeId = this.nodeIdsByPath.get(explorerPath);
		if (nodeId) {
			return nodeId;
		}
		const table = TABLE_IN_PATH.exec(explorerPath)?.[1];
		return table && this.tableIds.has(`table:${table}`) ? `table:${table}` : null;
	}
}

function listedPaths(output: unknown, key: 'matches' | 'files'): unknown[] {
	const entries = asRecord(output)[key];
	return Array.isArray(entries) ? entries.map((entry) => asRecord(entry).path) : [];
}

function asRecord(value: unknown): Record<string, unknown> {
	const parsed = typeof value === 'string' ? safeJsonParse(value) : value;
	return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {};
}

function safeJsonParse(value: string): unknown {
	try {
		return JSON.parse(value);
	} catch {
		return null;
	}
}
