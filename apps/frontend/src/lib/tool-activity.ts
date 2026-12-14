import type { UIToolPart } from '@nao/backend/chat';
import type { GroupablePart } from '@/types/ai';
import { getToolName, isReasoningPart, isToolSettled } from '@/lib/ai';
import { getFileName, getReadContextLabel } from '@/lib/file-path';
import { getMcpServerLabel, getMcpTarget, getMcpToolsLabel } from '@/lib/mcp';

type ToolInput = Record<string, unknown>;

/** Describes the latest tool call for a collapsed group title without flashing back to the summary. */
export const getLatestToolActivityLabel = (parts: GroupablePart[], appName: string): string | null => {
	const latestPart = findLatestToolPart(parts);
	return latestPart ? describeToolActivity(latestPart, appName) : null;
};

/** Parallel calls can settle out of order, so the newest call still running wins over the newest call overall. */
const findLatestToolPart = (parts: GroupablePart[]): UIToolPart | undefined => {
	const toolParts = parts.filter(isToolPart).reverse();
	return toolParts.find(isRunning) ?? toolParts[0];
};

const isToolPart = (part: GroupablePart): part is UIToolPart => {
	return !isReasoningPart(part);
};

const isRunning = (part: UIToolPart): boolean => {
	return !isToolSettled(part);
};

const describeToolActivity = (part: UIToolPart, appName: string): string | null => {
	const input = (part.input ?? {}) as ToolInput;

	const toolName = getToolName(part);

	switch (toolName) {
		case 'read':
			return describeRead(input, appName);
		case 'write':
			return withAsset('Saving', getFileName(asString(input.file_path)));
		case 'str_replace':
			return withAsset('Editing', getFileName(asString(input.file_path)));
		case 'search':
		case 'grep':
			return withAsset('Searching', asString(input.pattern));
		case 'list':
			return describeList(input, appName);
		case 'execute_sql':
		case 'execute_semantic_query':
			return withAsset('Running', asString(input.name)) ?? 'Running query';
		case 'mcp_call':
			return describeMcpCall(input, appName);
		case 'mcp_connect':
			return describeMcpConnect(input, appName);
		default:
			return `Running ${humanizeToolName(toolName)}`;
	}
};

const describeRead = (input: ToolInput, appName: string): string | null => {
	const filePath = asString(input.file_path);
	const mcpTarget = getMcpTarget(filePath);
	if (mcpTarget) {
		return mcpTarget.tool && mcpTarget.server
			? `Loading ${mcpTarget.tool} from ${getMcpServerLabel(mcpTarget.server, appName)}`
			: `Loading ${getMcpServerLabel(mcpTarget.server, appName)}`;
	}

	const fileName = getFileName(filePath);
	const contextLabel = getReadContextLabel(filePath);
	if (!fileName) {
		return null;
	}
	return contextLabel ? `Exploring ${fileName} from ${contextLabel}` : `Exploring ${fileName}`;
};

const describeList = (input: ToolInput, appName: string): string | null => {
	const path = asString(input.path);
	const mcpTarget = getMcpTarget(path);
	if (!mcpTarget) {
		return withAsset('Exploring', path);
	}
	return mcpTarget.server ? `Listing ${getMcpToolsLabel(mcpTarget.server, appName)}` : 'Listing MCP servers';
};

const describeMcpCall = (input: ToolInput, appName: string): string | null => {
	const server = asString(input.server);
	const tool = asString(input.tool);
	if (!server || !tool) {
		return null;
	}
	return `Using ${tool} from ${getMcpServerLabel(server, appName)}`;
};

const describeMcpConnect = (input: ToolInput, appName: string): string | null => {
	const server = asString(input.server);
	return server ? `Connecting to ${getMcpServerLabel(server, appName)}` : null;
};

const humanizeToolName = (toolName: string): string => {
	return toolName.replaceAll('_', ' ');
};

const withAsset = (verb: string, asset: string | undefined): string | null => {
	return asset ? `${verb} ${asset}` : null;
};

const asString = (value: unknown): string | undefined => {
	return typeof value === 'string' && value.trim() !== '' ? value : undefined;
};
