import { memo } from 'react';
import { StoryToolCall } from './story';
import {
	AutomationRunHistoryToolCall,
	GetAutomationToolCall,
	SaveAutomationToolCall,
	UpdateAutomationToolCall,
} from './automation-editor';
import { ClarificationToolCall } from './clarification';
import { GetGraphNodeToolCall, ListGraphNodesToolCall, ShowInGraphToolCall } from './context-graph';
import { CodemodeToolCall } from './codemode';
import {
	ApplyRecommendationToolCall,
	GetRecommendationToolCall,
	ListRecommendationsToolCall,
	SetRecommendationStatusToolCall,
} from './context-recommendations';
import { DefaultToolCall } from './default';
import { DisplayChartToolCall } from './display-chart';
import { DisplayMapToolCall } from './display-map';
import { ExecuteSandboxedCodeToolCall } from './execute-sandboxed-code';
import { ExecuteSemanticQueryToolCall } from './execute-semantic-query';
import { ExecuteSqlToolCall } from './execute-sql';
import { GrepToolCall } from './grep';
import { ListToolCall } from './list';
import { McpToolCall } from './mcp';
import { onboardingToolComponents } from './onboarding';
import { QueryAppDbToolCall } from './query-app-db';
import { ReadToolCall } from './read';
import { PagePreviewToolCall } from './page-preview';
import { PageQueryResultToolCall } from './page-query-result';
import { PageRenderToolCall } from './page-render';
import { RecordRecommendationToolCall } from './record-recommendation';
import { SearchToolCall } from './search';
import { StrReplaceToolCall } from './str-replace';
import { TaskToolCall } from './task';
import { WebFetchToolCall } from './web-fetch';
import { WebSearchToolCall } from './web-search';
import { WriteToolCall } from './write';
import type { StaticToolName, UIToolPart } from '@nao/backend/chat';
import { areToolPartsEqual, getToolName, isToolSettled } from '@/lib/ai';
import { ToolCallProvider } from '@/contexts/tool-call';
import { useAssistantMessage } from '@/contexts/assistant-message';

export type ToolCallComponentProps<TToolName extends StaticToolName | undefined = undefined> = {
	toolPart: UIToolPart<TToolName>;
};

const toolComponents: Partial<{
	[TToolName in StaticToolName]: React.ComponentType<ToolCallComponentProps<TToolName>>;
}> = {
	story: StoryToolCall,
	clarification: ClarificationToolCall,
	codemode: CodemodeToolCall,
	display_chart: DisplayChartToolCall,
	display_map: DisplayMapToolCall,
	execute_sandboxed_code: ExecuteSandboxedCodeToolCall,
	execute_sql: ExecuteSqlToolCall,
	execute_semantic_query: ExecuteSemanticQueryToolCall,
	grep: GrepToolCall,
	list: ListToolCall,
	read: ReadToolCall,
	page_preview: PagePreviewToolCall,
	page_query_result: PageQueryResultToolCall,
	page_render: PageRenderToolCall,
	search: SearchToolCall,
	str_replace: StrReplaceToolCall,
	task: TaskToolCall,
	write: WriteToolCall,
	...onboardingToolComponents,
};

export const dynamicToolComponents = {
	web_search: WebSearchToolCall,
	web_fetch: WebFetchToolCall,
	google_search: WebSearchToolCall,
	query_app_db: QueryAppDbToolCall,
	record_recommendation: RecordRecommendationToolCall,
	mcp_call: McpToolCall,
	mcp_connect: McpToolCall,
	get_automation: GetAutomationToolCall,
	update_automation: UpdateAutomationToolCall,
	save_automation: SaveAutomationToolCall,
	get_automation_run_history: AutomationRunHistoryToolCall,
	list_recommendations: ListRecommendationsToolCall,
	get_recommendation: GetRecommendationToolCall,
	apply_recommendation: ApplyRecommendationToolCall,
	set_recommendation_status: SetRecommendationStatusToolCall,
	list_graph_nodes: ListGraphNodesToolCall,
	get_graph_node: GetGraphNodeToolCall,
	show_in_graph: ShowInGraphToolCall,
} satisfies Record<string, React.ComponentType<ToolCallComponentProps>>;

export type DynamicToolName = keyof typeof dynamicToolComponents;

export const ToolCall = memo(({ toolPart }: { toolPart: UIToolPart }) => {
	const { isSettled: isMessageSettled } = useAssistantMessage();

	// Neither is the agent talking to the user: follow-ups render in their own strip, and a
	// built-in skill is internal guidance nobody should have to see the agent consult.
	if (
		toolPart.type === 'tool-suggest_follow_ups' ||
		toolPart.type === 'tool-load_skill' ||
		toolPart.type === 'tool-onboarding_progress'
	) {
		return null;
	}

	const toolName = getToolName(toolPart);

	const Component =
		(toolComponents[toolName as StaticToolName] as React.ComponentType<ToolCallComponentProps> | undefined) ??
		dynamicToolComponents[toolName as DynamicToolName];

	const Rendered = Component ? <Component toolPart={toolPart} /> : <DefaultToolCall toolPart={toolPart} />;

	return (
		<ToolCallProvider
			value={{
				toolPart,
				// Check if the assistant message itself is settled in case tool execution was interrupted and persisted as not settled (e.g. input streaming).
				isSettled: isMessageSettled || isToolSettled(toolPart),
			}}
		>
			{Rendered}
		</ToolCallProvider>
	);
}, arePropsEqual);

function arePropsEqual(previous: { toolPart: UIToolPart }, next: { toolPart: UIToolPart }): boolean {
	return areToolPartsEqual(previous.toolPart, next.toolPart);
}
