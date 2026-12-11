import { normalizeCitationMarkers } from '@nao/shared';
import { queryTableToMarkdown, replaceQueryTableLines } from '@nao/shared/query-table';
import type { QueryTable } from '@nao/shared/query-table';

import type { UIMessage, UIMessagePart, UIToolPart } from '@nao/backend/chat';

type QueryResult = { columns: string[]; data: Record<string, unknown>[]; is_preview?: boolean };
type QueryResults = Map<string, QueryResult>;

const QUERY_RESULT_PART_TYPES = new Set(['tool-execute_sql', 'tool-execute_semantic_query']);
const BLOCK_SEPARATOR = '\n\n';
const MESSAGE_SEPARATOR = '\n\n---\n\n';

export interface SerializeOptions {
	/** Include tool error text in the output. Off by default. */
	includeErrors?: boolean;
	/** Include `execute_sql` queries in the output. On by default. */
	includeSql?: boolean;
	/** Include `codemode` scripts (and their output) in the output. On by default. */
	includeCode?: boolean;
}

export interface ChatMetadata {
	title?: string;
	createdAt?: number;
	updatedAt?: number;
}

/**
 * Serializes a message to markdown: text parts plus the key tool calls (SQL
 * query, chart settings, scripts and their output), kept in part order so the
 * result reads like the rendered conversation. Query tables are written out from
 * the query results of `history`.
 */
export const getMessageMarkdown = (
	message: UIMessage,
	options: SerializeOptions = {},
	history: UIMessage[] = [message],
): string => serializeMessageParts(message, options, collectQueryResults(history));

/** Serializes a full chat to markdown, one section per message, with an optional metadata header. */
export const getChatMarkdown = (
	messages: UIMessage[],
	options: SerializeOptions = {},
	metadata?: ChatMetadata,
): string => {
	const queryResults = collectQueryResults(messages);
	const body = messages
		.map((message) => serializeMessage(message, options, queryResults))
		.filter((section): section is string => Boolean(section))
		.join(MESSAGE_SEPARATOR);
	const header = metadata ? serializeMetadata(metadata) : null;
	return header ? [header, body].filter(Boolean).join(MESSAGE_SEPARATOR) : body;
};

function serializeMetadata(metadata: ChatMetadata): string {
	const lines = [`# ${metadata.title?.trim() || 'nao chat'}`];
	const details: string[] = [];
	if (metadata.createdAt) {
		details.push(`**Created:** ${formatTimestamp(metadata.createdAt)}`);
	}
	if (metadata.updatedAt) {
		details.push(`**Last updated:** ${formatTimestamp(metadata.updatedAt)}`);
	}
	details.push(`**Exported:** ${formatTimestamp(Date.now())}`);
	return [lines[0], details.join('  \n')].join(BLOCK_SEPARATOR);
}

function formatTimestamp(ms: number): string {
	return new Date(ms).toLocaleString(undefined, {
		dateStyle: 'medium',
		timeStyle: 'short',
	});
}

function serializeMessageParts(message: UIMessage, options: SerializeOptions, queryResults: QueryResults): string {
	const blocks = message.parts
		.map((part) => serializePart(part, options, queryResults))
		.filter((block): block is string => Boolean(block));
	return blocks.join(BLOCK_SEPARATOR);
}

function serializeMessage(message: UIMessage, options: SerializeOptions, queryResults: QueryResults): string | null {
	const body = serializeMessageParts(message, options, queryResults);
	if (!body) {
		return null;
	}
	const heading = message.role === 'user' ? '## User' : '## Assistant';
	return `${heading}${BLOCK_SEPARATOR}${body}`;
}

function serializePart(part: UIMessagePart, options: SerializeOptions, queryResults: QueryResults): string | null {
	switch (part.type) {
		case 'text':
			return part.text.trim()
				? replaceQueryTableLines(normalizeCitationMarkers(part.text), (table) =>
						serializeQueryTable(table, queryResults),
					)
				: null;
		case 'tool-execute_sql':
			return serializeExecuteSql(part, options);
		case 'tool-display_chart':
			return serializeDisplayChart(part, options);
		case 'tool-codemode':
			return serializeCodemode(part, options);
		default:
			return null;
	}
}

function serializeQueryTable(table: QueryTable, queryResults: QueryResults): string {
	const result = queryResults.get(table.query_id);
	return result && holdsTableRows(table, result)
		? queryTableToMarkdown(table, result.columns, result.data)
		: `*Table: ${table.title ?? table.query_id}*`;
}

/** A large result only holds its first rows, which give the table's rows when it keeps them in order. */
function holdsTableRows(table: QueryTable, result: QueryResult): boolean {
	return !result.is_preview || (!table.sort && table.limit !== undefined && table.limit <= result.data.length);
}

/** Rows of every query the messages ran, by query id; pages read later do not replace them. */
function collectQueryResults(messages: UIMessage[]): QueryResults {
	const results: QueryResults = new Map();
	for (const part of messages.flatMap((message) => message.parts)) {
		const output = QUERY_RESULT_PART_TYPES.has(part.type) && 'output' in part ? part.output : undefined;
		if (isQueryOutput(output)) {
			results.set(output.id, output);
		}
	}
	return results;
}

function isQueryOutput(output: unknown): output is QueryResult & { id: string } {
	if (!output || typeof output !== 'object') {
		return false;
	}
	const candidate = output as Record<string, unknown>;
	return typeof candidate.id === 'string' && Array.isArray(candidate.columns) && Array.isArray(candidate.data);
}

function serializeExecuteSql(part: UIToolPart<'execute_sql'>, options: SerializeOptions): string | null {
	if (options.includeSql === false || shouldSkipErrored(part, options)) {
		return null;
	}
	const sql = part.input?.sql_query?.trim();
	if (!sql) {
		return null;
	}
	const name = part.input?.name?.trim();
	const sections = [name ? `**SQL — ${name}**` : '**SQL**', codeBlock('sql', sql)];
	appendError(sections, part.errorText);
	return sections.join(BLOCK_SEPARATOR);
}

function serializeDisplayChart(part: UIToolPart<'display_chart'>, options: SerializeOptions): string | null {
	const chartError = part.output?.success === false ? (part.output.error ?? 'Chart failed to render') : undefined;
	if (shouldSkipErrored(part, options) || (chartError && !options.includeErrors) || !part.input) {
		return null;
	}
	const title = part.input.title?.trim();
	const sections = [title ? `**Chart — ${title}**` : '**Chart**', codeBlock('json', stringify(part.input))];
	appendError(sections, part.errorText ?? chartError);
	return sections.join(BLOCK_SEPARATOR);
}

function serializeCodemode(part: UIToolPart<'codemode'>, options: SerializeOptions): string | null {
	const scriptError = part.output?.ok === false ? part.output.error?.message : undefined;
	if (options.includeCode === false || shouldSkipErrored(part, options) || (scriptError && !options.includeErrors)) {
		return null;
	}
	const code = part.input?.code?.trim();
	if (!code) {
		return null;
	}
	const description = part.input?.description?.trim();
	const sections = [description ? `**Script — ${description}**` : '**Script**', codeBlock('javascript', code)];
	const logs = part.output?.logs ?? [];
	if (logs.length > 0) {
		sections.push(`Logs:${BLOCK_SEPARATOR}${codeBlock('', logs.join('\n'))}`);
	}
	const result = part.output?.result;
	if (result !== undefined) {
		sections.push(`Output:${BLOCK_SEPARATOR}${codeBlock('json', prettifyJson(result))}`);
	}
	appendError(sections, part.errorText ?? scriptError);
	return sections.join(BLOCK_SEPARATOR);
}

function prettifyJson(json: string): string {
	try {
		return stringify(JSON.parse(json));
	} catch {
		return json;
	}
}

/** When errors are excluded, a failed tool call is dropped entirely (input included). */
function shouldSkipErrored(part: { state: string; errorText?: string }, options: SerializeOptions): boolean {
	return !options.includeErrors && (part.state === 'output-error' || Boolean(part.errorText));
}

function appendError(sections: string[], errorText: string | undefined): void {
	if (errorText) {
		sections.push(`Error: ${errorText}`);
	}
}

function codeBlock(language: string, content: string): string {
	return `\`\`\`${language}\n${content}\n\`\`\``;
}

function stringify(value: unknown): string {
	return JSON.stringify(value, null, 2);
}
