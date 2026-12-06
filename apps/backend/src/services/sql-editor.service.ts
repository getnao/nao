import { getWarehouseColumnSecurityTable, isWarehouseColumnAllowed } from '@nao/shared';
import { LOCAL_DATABASE_ID } from '@nao/shared/tools';
import { TRPCError } from '@trpc/server';
import { generateText } from 'ai';

import { disableModelReasoning } from '../agents/providers';
import { llmTelemetry } from '../agents/telemetry';
import { executeQuery } from '../agents/tools/execute-sql';
import { getDatabaseContextCatalog } from '../agents/user-rules';
import { type ConfiguredDatabase, extractConfiguredDatabases } from '../utils/nao-config';
import { detectQueryRowLimit, isReadOnlySqlQuery } from '../utils/sql-filter';
import { buildChatlessToolContext } from './agent';
import { resolveUserBackgroundModel } from './background-model.service';
import { isWarehouseTableAllowed, resolveProjectContextAccess } from './user-group-context-access.service';

export const DEFAULT_ROW_LIMIT = 1000;
export const MAX_RETURNED_ROWS = 10_000;

const DIALECTS_WITHOUT_LIMIT_CLAUSE = new Set(['mssql', 'fabric']);
const MAX_OUTPUT_TOKENS = 4096;
const MAX_DETAILED_TABLES = 12;
const MAX_LISTED_TABLES = 150;
const MAX_COLUMNS_PER_TABLE = 80;

export interface SqlEditorMember {
	projectId: string;
	projectFolder: string;
	userId: string;
}

export interface SqlEditorTable {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
	columns: string[];
}

export interface SqlEditorCatalog {
	databases: Pick<ConfiguredDatabase, 'id' | 'type'>[];
	tables: SqlEditorTable[];
}

export interface SqlEditorResult {
	columns: string[];
	rows: Record<string, unknown>[];
	rowCount: number;
	/** The limit the editor added to a query that had none, null when the query ran as written. */
	defaultLimit: number | null;
	durationMs: number;
}

/** The connections of the project and the tables and columns the member's groups let them read. */
export async function getSqlEditorCatalog(member: SqlEditorMember): Promise<SqlEditorCatalog> {
	const access = await resolveProjectContextAccess(member.projectId, member.userId, member.projectFolder);
	const tables = getDatabaseContextCatalog(member.projectFolder)
		.objects.filter(
			(table) =>
				isWarehouseTableAllowed(access.warehouseTableAccess, table) &&
				getWarehouseColumnSecurityTable(access.warehouseColumnSecurity, table)?.access !== 'blocked',
		)
		.map((table) => ({
			...table,
			columns: table.columns.filter((column) =>
				isWarehouseColumnAllowed(access.warehouseColumnSecurity, table, column),
			),
		}));
	return { databases: listWarehouseDatabases(member.projectFolder), tables };
}

/** Runs under the same guards as the agent's execute_sql: table, column and row security, read-only unless writes are enabled. */
export async function runSqlEditorQuery(
	member: SqlEditorMember,
	query: { sql: string; databaseId?: string },
): Promise<SqlEditorResult> {
	const database = requireWarehouseDatabase(member.projectFolder, query.databaseId);
	const context = await buildChatlessToolContext({
		projectId: member.projectId,
		userId: member.userId,
		querySource: 'sqlEditor',
	});
	const limited = await applyDefaultRowLimit(query.sql, database?.type);
	const startedAt = Date.now();
	const output = await executeQuery({ sql_query: limited.sql, database_id: database?.id }, context).catch(
		rethrowAsBadRequest,
	);
	return {
		columns: output.columns,
		rows: output.data.slice(0, MAX_RETURNED_ROWS) as Record<string, unknown>[],
		rowCount: output.row_count,
		defaultLimit: limited.defaultLimit,
		durationMs: Date.now() - startedAt,
	};
}

/** Writes a statement from `prompt`, or rewrites `sql` when the member is editing one. */
export async function writeSqlEditorQuery(
	member: SqlEditorMember,
	request: { prompt: string; sql?: string; databaseId?: string },
): Promise<string> {
	const database = requireWarehouseDatabase(member.projectFolder, request.databaseId);
	const model = await resolveUserBackgroundModel({
		projectId: member.projectId,
		userId: member.userId,
		usageContext: { userId: member.userId, projectId: member.projectId, category: 'sql_editor' },
	});
	if (!model) {
		throw badRequest('No model is available to write SQL. Ask an admin to configure one.');
	}

	const catalog = await getSqlEditorCatalog(member);
	const tables = catalog.tables.filter((table) => !database?.type || table.databaseType === database.type);
	const { text } = await generateText({
		...disableModelReasoning(model.provider, model.model),
		system: buildWriterSystemPrompt(database?.type, rankTables(tables, `${request.prompt}\n${request.sql ?? ''}`)),
		messages: [{ role: 'user', content: buildWriterMessage(request.prompt, request.sql) }],
		maxOutputTokens: MAX_OUTPUT_TOKENS,
		experimental_telemetry: llmTelemetry('nao-sql-editor', { projectId: member.projectId }),
	});
	return stripCodeFence(text);
}

/**
 * A query without a limit of its own gets one, so a `SELECT *` on a large table does not load it whole.
 * Left alone: writes, statements that are not queries and dialects without a LIMIT clause.
 */
export async function applyDefaultRowLimit(
	sql: string,
	databaseType: string | undefined,
): Promise<{ sql: string; defaultLimit: number | null }> {
	const isLimitable =
		!DIALECTS_WITHOUT_LIMIT_CLAUSE.has(databaseType ?? '') &&
		/^(?:\s|--[^\n]*\n|\/\*[\s\S]*?\*\/)*(?:select|with)\b/i.test(sql) &&
		detectQueryRowLimit(sql) === null &&
		(await isReadOnlySqlQuery(sql));
	if (!isLimitable) {
		return { sql, defaultLimit: null };
	}
	return { sql: `${sql.replace(/[;\s]+$/, '')}\nLIMIT ${DEFAULT_ROW_LIMIT}`, defaultLimit: DEFAULT_ROW_LIMIT };
}

/** The tables the request most likely needs, best first: the model gets the columns of the first ones only. */
export function rankTables(tables: SqlEditorTable[], text: string): SqlEditorTable[] {
	const words = new Set(text.toLowerCase().match(/[a-z0-9]{3,}/g) ?? []);
	const score = (table: SqlEditorTable) => {
		const nameWords = table.table.toLowerCase().split(/[^a-z0-9]+/);
		const columnWords = table.columns.flatMap((column) => column.toLowerCase().split(/[^a-z0-9]+/));
		return (
			3 * nameWords.filter((word) => words.has(word) || words.has(`${word}s`)).length +
			columnWords.filter((word) => words.has(word)).length / Math.max(columnWords.length, 1)
		);
	};
	return tables
		.map((table) => ({ table, score: score(table) }))
		.sort((left, right) => right.score - left.score)
		.map(({ table }) => table);
}

function buildWriterSystemPrompt(dialect: string | undefined, rankedTables: SqlEditorTable[]): string {
	const detailed = rankedTables.slice(0, MAX_DETAILED_TABLES);
	const listed = rankedTables.slice(MAX_DETAILED_TABLES, MAX_DETAILED_TABLES + MAX_LISTED_TABLES);
	return [
		`You write ${dialect ?? 'standard'} SQL in the SQL editor of a data team.`,
		'The user gives an instruction and, when they are editing, the statement to change.',
		'Answer with one SQL statement and nothing else: no explanation, no Markdown fence, no trailing semicolon.',
		'When a statement is given, return it rewritten in full, changing only what the instruction asks and keeping its formatting.',
		'Write read-only queries, and use only the tables and columns below, schema-qualified as written.',
		'',
		'Tables with their columns:',
		...detailed.map(
			(table) => `- ${table.schema}.${table.table} (${table.columns.slice(0, MAX_COLUMNS_PER_TABLE).join(', ')})`,
		),
		...(listed.length > 0 ? ['', 'Other tables:', listed.map((t) => `${t.schema}.${t.table}`).join(', ')] : []),
	].join('\n');
}

function buildWriterMessage(prompt: string, sql: string | undefined): string {
	return sql?.trim() ? `Statement to change:\n${sql}\n\nInstruction: ${prompt}` : `Instruction: ${prompt}`;
}

function stripCodeFence(text: string): string {
	return text
		.trim()
		.replace(/^```[a-z]*\n?/i, '')
		.replace(/\n?```$/, '')
		.replace(/;\s*$/, '')
		.trim();
}

function listWarehouseDatabases(projectFolder: string): Pick<ConfiguredDatabase, 'id' | 'type'>[] {
	return extractConfiguredDatabases(projectFolder)
		.filter((database) => database.id !== LOCAL_DATABASE_ID)
		.map(({ id, type }) => ({ id, type }));
}

/** Undefined when the project has a single connection and the request names none: the warehouse service picks it. */
function requireWarehouseDatabase(projectFolder: string, databaseId: string | undefined) {
	const databases = listWarehouseDatabases(projectFolder);
	const database = databaseId ? databases.find((candidate) => candidate.id === databaseId) : databases[0];
	if (databaseId && !database) {
		throw badRequest(`Database "${databaseId}" is not a warehouse connection of this project.`);
	}
	return database;
}

function rethrowAsBadRequest(error: unknown): never {
	throw badRequest(error instanceof Error ? error.message : 'Failed to run query');
}

function badRequest(message: string): TRPCError {
	return new TRPCError({ code: 'BAD_REQUEST', message });
}
