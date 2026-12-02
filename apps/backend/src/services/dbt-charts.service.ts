import { story } from '@nao/shared/tools';

import { env } from '../env';
import type { ChatlessToolContext, ToolContext } from '../types/tools';
import { extractConfiguredDatabases } from '../utils/nao-config';
import { buildChatlessToolContext } from './agent';
import { resolveExcludedColumnEnforcement } from './excluded-columns.service';
import { isWarehouseSqlEnabled } from './semantic-layer.service';
import { serializeRunSqlQueryTag } from './sql-query-tag.service';
import { buildWarehouseSqlOptions, requestWarehouseSql, WarehouseSqlError } from './warehouse-sql.service';

export interface BoardRequest {
	/** The YAML of the board. */
	board: string;
	variables?: Record<string, unknown>;
	/** `html` is a standalone page with live controls; `text` is the summary an agent reads. */
	format: 'html' | 'text';
}

export interface RenderedBoard {
	/** Null when the board could not be drawn at all: `errors` then says why. */
	output: string | null;
	errors: string[];
	warnings: string[];
}

const BOARD_FENCE = new RegExp(
	`^ {0,3}(\`{3,})${story.BOARD_LANGUAGE}[^\\n]*\\n([\\s\\S]*?)^ {0,3}\\1\`*[ \\t]*$`,
	'gm',
);

/**
 * Renders a dbt Charts board as the person looking at it: each of its queries runs under their table
 * access, column and row security, as any SQL they run.
 */
export async function renderBoardAsViewer(
	viewer: { projectId: string; userId: string },
	request: BoardRequest,
): Promise<RenderedBoard> {
	return renderBoard(await buildChatlessToolContext({ ...viewer, querySource: 'story' }), request);
}

export async function renderBoard(
	toolContext: ToolContext | ChatlessToolContext,
	request: BoardRequest,
): Promise<RenderedBoard> {
	if (!isWarehouseSqlEnabled(toolContext.semanticLayerMode)) {
		return unrendered('Raw SQL on the warehouse is disabled in this project, so dbt Charts boards cannot run.');
	}
	const enforceExcludedColumns = await resolveExcludedColumnEnforcement(
		toolContext.projectId,
		toolContext.agentSettings,
	);
	try {
		return await requestWarehouseSql<RenderedBoard>(
			'/dbt_charts/render',
			{ ...request, query_tags: serializeBoardQueryTags(toolContext) },
			buildWarehouseSqlOptions({ toolContext, enforceExcludedColumns }, undefined),
		);
	} catch (error) {
		if (error instanceof WarehouseSqlError) {
			return unrendered(error.message);
		}
		throw error;
	}
}

/** What each board fenced in a story draws or why it fails, for the agent that just wrote it. */
export async function reportStoryBoards(toolContext: ToolContext, code: string): Promise<string[]> {
	const boards = [...code.matchAll(BOARD_FENCE)].map((fence) => fence[2]);
	const rendered = await Promise.all(boards.map((board) => renderBoard(toolContext, { board, format: 'text' })));
	return rendered.map(({ output, errors, warnings }) => [output ?? errors.join('\n'), ...warnings].join('\n'));
}

/** A page of the guide dbt Charts ships for agents writing boards. */
export async function readBoardGuide(page: string): Promise<string> {
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}/dbt_charts/skills/${encodeURIComponent(page)}`, {
		headers: { 'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET },
	});
	const result = await response.json().catch(() => ({ detail: response.statusText }));
	if (!response.ok) {
		throw new Error(typeof result.detail === 'string' ? result.detail : `dbt Charts has no "${page}" guide.`);
	}
	return result.body;
}

/** A board names the database of each of its queries, so their tag is rendered for every database of the project. */
function serializeBoardQueryTags({ projectFolder, sqlQueryTag }: ToolContext | ChatlessToolContext) {
	if (!sqlQueryTag) {
		return undefined;
	}
	const tags = extractConfiguredDatabases(projectFolder).map(({ id }) => [
		id,
		serializeRunSqlQueryTag(sqlQueryTag, id),
	]);
	return Object.fromEntries(tags.filter(([, tag]) => tag));
}

function unrendered(reason: string): RenderedBoard {
	return { output: null, errors: [reason], warnings: [] };
}
