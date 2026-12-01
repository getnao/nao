import { useMemo } from 'react';
import { TOOL_LABELS, pluralize } from '@nao/shared';
import type { GroupablePart } from '@/types/ai';
import { isReasoningPart } from '@/lib/ai';
import { getPartMcpServer, isMcpPart, isNaoInternalMcpServer } from '@/lib/mcp';
import { getLatestToolActivityLabel } from '@/lib/tool-activity';
import { useThrottledValue } from '@/hooks/use-throttled-value';
import { useAppName } from '@/hooks/use-branding';

/** Each title stays on screen at least this long, so fast successive tool calls remain readable. */
export const MIN_TITLE_DISPLAY_MS = 1000;

/**
 * Creates a summary title for the tool group based on the tool calls (e.g. "Explored X files, X folders (X errors)").
 * While the group is loading and collapsed, the title follows the latest tool call instead (e.g. "Exploring crm.md from docs").
 * A settled title, when given, replaces the summary once the group is done.
 */
export const useToolGroupSummaryTitle = (opts: {
	parts: GroupablePart[];
	isLoading: boolean;
	isExpanded: boolean;
	settledTitle?: string;
}): string => {
	const { parts, isLoading, isExpanded, settledTitle } = opts;
	const appName = useAppName();

	const title = useMemo(() => {
		const latestToolLabel = isLoading && !isExpanded ? getLatestToolActivityLabel(parts, appName) : null;
		const doneTitle = isLoading ? undefined : settledTitle;
		const fullTitle = latestToolLabel ?? doneTitle ?? createAggregateTitle(parts, isLoading, appName);
		const errorCount = parts.filter((part) => !isReasoningPart(part) && !!part.errorText).length;
		if (!errorCount) {
			return fullTitle;
		}
		return `${fullTitle} (${errorCount} ${pluralize('error', errorCount)})`;
	}, [isLoading, isExpanded, parts, settledTitle, appName]);

	return useThrottledValue(title, MIN_TITLE_DISPLAY_MS, isLoading);
};

const createAggregateTitle = (parts: GroupablePart[], isLoading: boolean, appName: string): string => {
	const mcpParts = parts.filter(isMcpPart);
	const nonMcpParts = parts.filter((part) => !isMcpPart(part));
	const toolCallsSummary = createToolCallsSummary(nonMcpParts);
	const mcpLabel = createMcpLabel(mcpParts, appName);
	const exploreVerb = isLoading ? 'Exploring' : 'Explored';

	if (mcpLabel && toolCallsSummary) {
		return `${exploreVerb} ${toolCallsSummary}, ${isLoading ? 'using' : 'used'} ${mcpLabel}`;
	}
	if (mcpLabel) {
		return `${isLoading ? 'Using' : 'Used'} ${mcpLabel}`;
	}
	if (toolCallsSummary) {
		return `${exploreVerb} ${toolCallsSummary}`;
	}
	return isLoading && parts.every(isReasoningPart) ? 'Thinking' : exploreVerb;
};

const createMcpLabel = (parts: GroupablePart[], appName: string): string | null => {
	if (parts.length === 0) {
		return null;
	}

	const servers: string[] = [];
	for (const part of parts) {
		const server = getPartMcpServer(part);
		if (server && !servers.includes(server)) {
			servers.push(server);
		}
	}

	if (servers.length === 0) {
		return 'MCP tools';
	}

	const labels: string[] = [];
	if (servers.some(isNaoInternalMcpServer)) {
		labels.push(`${appName} tools`);
	}
	const externalServers = servers.filter((server) => !isNaoInternalMcpServer(server));
	if (externalServers.length > 0) {
		labels.push(`${externalServers.join(', ')} MCP tools`);
	}
	return labels.join(', ');
};

const createToolCallsSummary = (parts: GroupablePart[]): string => {
	const countByNoun = new Map<string, number>();

	for (const part of parts) {
		const noun = TOOL_LABELS[part.type];
		if (noun) {
			countByNoun.set(noun, (countByNoun.get(noun) ?? 0) + 1);
		}
	}

	const segments = [...countByNoun.entries()].map(([noun, count]) => {
		const countClamped = Math.min(count, 10);
		const isClamped = countClamped !== count;
		return `${countClamped}${isClamped ? '+' : ''} ${pluralize(noun, count)}`;
	});

	return segments.join(', ');
};
