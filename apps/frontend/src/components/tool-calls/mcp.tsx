import { countPlottedRows } from '@nao/shared/chart-series';
import { DEFAULT_CHAT_CHART_HEIGHT, usesDefaultChartAspect } from '@nao/shared/chart-types';
import { parseChartBlock } from '@nao/shared/story-segments';
import { Streamdown } from 'streamdown';
import { ChartDisplay } from './display-chart';
import { TableDisplay } from './display-table';
import { McpTitle } from './mcp-title';
import { ToolCallWrapper } from './tool-call-wrapper';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import type { ChartType } from '@nao/shared/chart-types';
import type { ReactNode } from 'react';

import type { ToolCallComponentProps } from '.';
import { useAgentMessagesSelector } from '@/contexts/agent.provider';
import { useToolCallContext } from '@/contexts/tool-call';
import { getToolName } from '@/lib/ai';
import { getMcpServerLabel } from '@/lib/mcp';
import { useAppName } from '@/hooks/use-branding';
import { markdownLinkSafety } from '@/components/external-link-dialog';

type McpContent = { type: string; text: string };
type SqlData = Record<string, unknown>[];

const sqlDataByMessages = new WeakMap<UIMessage[], Map<string, SqlData | null>>();

const extractChartBlock = (output: unknown): string | null => {
	if (output && typeof output === 'object' && !Array.isArray(output)) {
		const block = (output as Record<string, unknown>).block;
		if (typeof block === 'string' && /^<chart\s/.test(block)) {
			return block;
		}
	}
	return null;
};

const findSqlData = (messages: UIMessage[], queryId: string): SqlData | null => {
	let sqlDataByQueryId = sqlDataByMessages.get(messages);
	if (!sqlDataByQueryId) {
		sqlDataByQueryId = new Map();
		sqlDataByMessages.set(messages, sqlDataByQueryId);
	}

	if (sqlDataByQueryId.has(queryId)) {
		return sqlDataByQueryId.get(queryId) ?? null;
	}

	for (const message of messages) {
		for (const part of message.parts) {
			const output = (part as UIToolPart).output;
			if (output && typeof output === 'object' && !Array.isArray(output)) {
				const typed = output as Record<string, unknown>;
				if (typed.query_id === queryId && Array.isArray(typed.data)) {
					const data = typed.data as SqlData;
					sqlDataByQueryId.set(queryId, data);
					return data;
				}
			}
		}
	}

	sqlDataByQueryId.set(queryId, null);
	return null;
};

const McpChartOutput = ({ chartBlock }: { chartBlock: string }) => {
	const attrString = chartBlock.match(/^<chart\s+([\s\S]*?)\s*\/?>$/)?.[1] ?? '';
	const chart = parseChartBlock(attrString);
	const data = useAgentMessagesSelector((messages) => (chart ? findSqlData(messages, chart.queryId) : null));

	if (!chart || chart.series.length === 0) {
		return null;
	}

	if (!data || data.length === 0) {
		return (
			<div className='my-2 rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground'>
				Chart data unavailable
			</div>
		);
	}

	const rowCount = countPlottedRows(data, chart.xAxisKey, chart.breakdownKey);
	const usesAspectRatio = usesDefaultChartAspect({
		chartType: chart.chartType,
		rowCount,
		requestedHeight: chart.height,
		defaultHeight: DEFAULT_CHAT_CHART_HEIGHT,
	});

	return (
		<div className='my-4 flex w-full flex-col gap-1.5'>
			{chart.chartType !== 'kpi_card' && chart.title && (
				<span className='text-sm font-medium text-foreground'>{chart.title}</span>
			)}
			<div className={`w-full ${usesAspectRatio ? 'aspect-3/2' : ''}`}>
				<ChartDisplay
					data={data}
					chartType={chart.chartType as ChartType}
					xAxisKey={chart.xAxisKey}
					xAxisType={chart.xAxisType === 'number' ? 'number' : 'category'}
					xAxisLabel={chart.xAxisLabel}
					series={chart.series}
					title={chart.title}
					yAxisMin={chart.yAxisMin}
					yAxisMax={chart.yAxisMax}
					yAxisLabel={chart.yAxisLabel}
					yAxisRightMin={chart.yAxisRightMin}
					yAxisRightMax={chart.yAxisRightMax}
					yAxisRightLabel={chart.yAxisRightLabel}
					showLegend={chart.showLegend}
					breakdownKey={chart.breakdownKey}
					breakdownLimit={chart.breakdownLimit}
					height={chart.height}
					defaultHeight={DEFAULT_CHAT_CHART_HEIGHT}
				/>
			</div>
		</div>
	);
};

const extractText = (output: unknown): string | null => {
	if (typeof output === 'string') {
		return output;
	}
	if (output && typeof output === 'object') {
		const content = (output as { content?: McpContent[] }).content;
		if (Array.isArray(content)) {
			return content
				.filter((c) => c.type === 'text')
				.map((c) => c.text)
				.join('\n');
		}
	}
	return null;
};

const tryParseJson = (text: string): unknown => {
	try {
		return JSON.parse(text);
	} catch {
		return null;
	}
};

const isArrayOfObjects = (value: unknown): value is Record<string, unknown>[] =>
	Array.isArray(value) && value.length > 0 && typeof value[0] === 'object' && value[0] !== null;

const isPlainObject = (value: unknown): value is Record<string, unknown> =>
	typeof value === 'object' && value !== null && !Array.isArray(value);

const KeyValueView = ({ data }: { data: Record<string, unknown> }) => (
	<div className='overflow-auto max-h-80 py-1'>
		{Object.entries(data).map(([key, value]) => (
			<div key={key} className='flex items-start gap-3 px-3 py-1 text-xs hover:bg-background/50 rounded'>
				<span className='text-foreground/50 shrink-0 min-w-24'>{key}</span>
				<span className='font-mono text-foreground/80 break-all'>{String(value ?? '')}</span>
			</div>
		))}
	</div>
);

const ListView = ({ data }: { data: unknown[] }) => (
	<div className='overflow-auto max-h-80 py-1'>
		{data.map((item, i) => (
			<div key={i} className='px-3 py-1 text-xs font-mono text-foreground/80 hover:bg-background/50 rounded'>
				{typeof item === 'object' ? JSON.stringify(item) : String(item)}
			</div>
		))}
	</div>
);

const McpOutputContent = ({ text }: { text: string }) => {
	const parsed = tryParseJson(text);

	if (isArrayOfObjects(parsed)) {
		return <TableDisplay data={parsed} showRowCount={false} tableContainerClassName='max-h-80' />;
	}
	if (Array.isArray(parsed)) {
		return <ListView data={parsed} />;
	}
	if (isPlainObject(parsed)) {
		return <KeyValueView data={parsed} />;
	}

	return (
		<div className='px-3 py-2 overflow-auto max-h-80 markdown-small'>
			<Streamdown linkSafety={markdownLinkSafety} mode='static'>
				{text}
			</Streamdown>
		</div>
	);
};

const getMcpTitle = (toolPart: UIToolPart, fallback: string, appName: string): ReactNode | string => {
	const input = (toolPart as { input?: { server?: string; tool?: string } }).input;
	if (!input?.server) {
		return fallback;
	}
	if (!input.tool) {
		return <McpTitle server={input.server}>Connecting to {getMcpServerLabel(input.server, appName)}</McpTitle>;
	}
	return (
		<McpTitle server={input.server}>
			Using <em>{input.tool}</em> from {getMcpServerLabel(input.server, appName)}
		</McpTitle>
	);
};

const getConnectedTools = (output: unknown): string[] | null => {
	const tools = isPlainObject(output) ? output.tools : null;
	return Array.isArray(tools) ? tools.map(String) : null;
};

const getAuthRequiredServer = (output: unknown): string | null => {
	if (output && typeof output === 'object' && (output as { mcpAuthRequired?: boolean }).mcpAuthRequired) {
		const server = (output as { server?: string }).server;
		return typeof server === 'string' ? server : null;
	}
	return null;
};

export const McpToolCall = ({ toolPart }: ToolCallComponentProps) => {
	const { isSettled } = useToolCallContext();
	const title = getMcpTitle(toolPart, getToolName(toolPart), useAppName());

	if (isSettled) {
		const authServer = getAuthRequiredServer(toolPart.output);
		if (authServer) {
			return (
				<ToolCallWrapper title={title}>
					<div className='px-3 py-2 text-sm text-muted-foreground'>
						Waiting for you to connect to <span className='font-medium text-foreground'>{authServer}</span>.
					</div>
				</ToolCallWrapper>
			);
		}

		const connectedTools = getConnectedTools(toolPart.output);
		if (connectedTools) {
			return (
				<ToolCallWrapper title={title}>
					<div className='px-3 py-2 text-sm text-muted-foreground'>
						{connectedTools.length > 0
							? `${connectedTools.length} tools available: ${connectedTools.join(', ')}`
							: 'No tool available on this server.'}
					</div>
				</ToolCallWrapper>
			);
		}

		const chartBlock = extractChartBlock(toolPart.output);
		if (chartBlock) {
			return <McpChartOutput chartBlock={chartBlock} />;
		}
	}

	const text = isSettled ? extractText(toolPart.output) : null;
	return <ToolCallWrapper title={title}>{text !== null && <McpOutputContent text={text} />}</ToolCallWrapper>;
};
