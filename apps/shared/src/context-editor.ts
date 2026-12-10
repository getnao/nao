/** The tools of the Context Hub chat that change a context file, whose output names the files they changed. */
export const CONTEXT_EDITOR_FILE_TOOL_NAMES = [
	'edit_context_file',
	'create_context_file',
	'apply_recommendation',
] as const;

/** The tools of the Context Hub chat that change the recommendations shown beside the context. */
export const CONTEXT_EDITOR_RECOMMENDATION_TOOL_NAMES = ['apply_recommendation', 'set_recommendation_status'] as const;

/** The tools of the Context Hub chat that change a personal skill or a request to share one. */
export const CONTEXT_EDITOR_SKILL_TOOL_NAMES = [
	'update_personal_skill',
	'request_personal_skill_share',
	'review_share_request',
] as const;

export type ContextEditorFileToolName = (typeof CONTEXT_EDITOR_FILE_TOOL_NAMES)[number];

export interface ContextEditorFileChange {
	path: string;
}

export interface ContextRecommendationEditConflict {
	path: string;
	reason: string;
}

export interface ContextRecommendationApplyResult {
	recommendationId: string;
	title: string;
	/** Files the recommendation's edits were written to, in the user's changes. */
	changedPaths: string[];
	/** Files that already held the proposed content. */
	unchangedPaths: string[];
	conflicts: ContextRecommendationEditConflict[];
	status: 'open' | 'applied' | 'dismissed';
}

export function isContextEditorFileToolName(name: string): name is ContextEditorFileToolName {
	return CONTEXT_EDITOR_FILE_TOOL_NAMES.some((toolName) => toolName === name);
}

export function isContextEditorSkillToolName(name: string): boolean {
	return CONTEXT_EDITOR_SKILL_TOOL_NAMES.some((toolName) => toolName === name);
}

export function isContextEditorRecommendationToolName(name: string): boolean {
	return CONTEXT_EDITOR_RECOMMENDATION_TOOL_NAMES.some((toolName) => toolName === name);
}

/** The context files a settled tool call of the Context Hub chat changed. */
export function getChangedContextPaths(
	toolName: ContextEditorFileToolName,
	output: ContextEditorFileChange | ContextRecommendationApplyResult,
): string[] {
	if (toolName === 'apply_recommendation') {
		return (output as ContextRecommendationApplyResult).changedPaths;
	}
	return [(output as ContextEditorFileChange).path];
}

/** The tool of the Context Hub chat that drives the context graph the user looks at. */
export const SHOW_IN_GRAPH_TOOL_NAME = 'show_in_graph';

export const CONTEXT_GRAPH_LENSES = ['tables', 'files', 'all'] as const;
export const CONTEXT_GRAPH_COLOR_MODES = ['usage', 'type'] as const;
export const CONTEXT_GRAPH_USAGE_SIGNALS = ['all', 'read', 'grep', 'sql', 'skill', 'chats'] as const;

export type ContextGraphLens = (typeof CONTEXT_GRAPH_LENSES)[number];
export type ContextGraphColorMode = (typeof CONTEXT_GRAPH_COLOR_MODES)[number];
export type ContextGraphUsageSignal = (typeof CONTEXT_GRAPH_USAGE_SIGNALS)[number];

/** How the context graph is set up, by the user in the hub or by the agent through `show_in_graph`. */
export interface ContextGraphViewState {
	lens: ContextGraphLens;
	colorMode: ContextGraphColorMode;
	signal: ContextGraphUsageSignal;
	selectedId: string | null;
	highlightedIds: string[];
	/** Why the agent highlighted the nodes, shown above the graph. */
	caption: string | null;
}

/** What `show_in_graph` changes: the nodes it points at, and the settings it names, the others staying as they are. */
export type ContextGraphViewChange = Partial<Pick<ContextGraphViewState, 'lens' | 'colorMode' | 'signal'>> &
	Pick<ContextGraphViewState, 'selectedId' | 'highlightedIds' | 'caption'>;

export interface ShowInGraphResult {
	change: ContextGraphViewChange;
	/** The nodes asked for that are not in the graph. */
	notFound: string[];
}

const USAGE_SIGNAL_COUNTERS: Record<ContextGraphUsageSignal, string[]> = {
	all: ['read', 'list', 'grep', 'search', 'skill', 'sql'],
	read: ['read', 'list'],
	grep: ['grep', 'search'],
	sql: ['sql'],
	skill: ['skill'],
	chats: ['chats'],
};

/** How many times the agent touched a node of the context graph, by the kind of tool call picked. */
export function countGraphUsage(
	usage: Partial<Record<string, number>> | undefined,
	signal: ContextGraphUsageSignal,
): number {
	return USAGE_SIGNAL_COUNTERS[signal].reduce((total, counter) => total + (usage?.[counter] ?? 0), 0);
}

export const CONTEXT_GRAPH_TABLE_SOURCES = ['context', 'queried', 'app', 'dbt'] as const;

/**
 * Where a table of the context graph comes from: synced into the context, queried by the agent without being in the
 * context, a view of nao's own database queried in admin mode, or only inferred from the dbt project and never queried.
 */
export type ContextGraphTableSource = (typeof CONTEXT_GRAPH_TABLE_SOURCES)[number];

export function tableSource(table: {
	synced?: boolean;
	appView?: boolean;
	usage?: Partial<Record<string, number>>;
}): ContextGraphTableSource {
	if (table.synced) {
		return 'context';
	}
	if (table.appView) {
		return 'app';
	}
	return countGraphUsage(table.usage, 'sql') > 0 ? 'queried' : 'dbt';
}
