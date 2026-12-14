import { story } from '@nao/shared/tools';

import { env } from '../env';
import type { AgentSettings } from '../types/agent-settings';
import type { ChatlessToolContext, ToolContext } from '../types/tools';
import { extractConfiguredDatabases } from '../utils/nao-config';
import { resolveCanonicalProjectPath } from '../utils/tools';
import { buildChatlessToolContext } from './agent';
import { resolveExcludedColumnEnforcement } from './excluded-columns.service';
import { isProjectContextPathAllowed } from './project-context-path-access.service';
import { isWarehouseSqlEnabled } from './semantic-layer.service';
import { serializeRunSqlQueryTag } from './sql-query-tag.service';
import { buildWarehouseSqlOptions, requestWarehouseSql, WarehouseSqlError } from './warehouse-sql.service';

/** A board is either its YAML or the path, in the project, of the file that holds it. */
export type BoardSource = { board: string } | { path: string };

export type BoardRequest = BoardSource & {
	variables?: Record<string, unknown>;
	/** `html` is a standalone page with live controls; `text` is the summary an agent reads. */
	format: 'html' | 'text';
};

export interface RenderedBoard {
	/** Null when the board could not be drawn at all: `errors` then says why. */
	output: string | null;
	errors: string[];
	warnings: string[];
}

/** A board kept as a file of the project, such as `repos/shop/charts/revenue.yml`. */
export interface BoardFile {
	path: string;
	title: string;
	notes: string;
	chartTypes: string[];
	updatedAt: string;
}

type Viewer = { projectId: string; userId: string };
type AnyToolContext = ToolContext | ChatlessToolContext;

const BOARD_FENCE = new RegExp(
	`^ {0,3}(\`{3,})${story.BOARD_LANGUAGE}[^\\n]*\\n([\\s\\S]*?)^ {0,3}\\1\`*[ \\t]*$`,
	'gm',
);

/**
 * Whether a board can render in this run: a project admin turned dbt Charts on, and its queries, which are
 * raw SQL, may reach the warehouse.
 */
export function canDrawBoards(toolContext: BoardGate | undefined): boolean {
	return isDbtChartsEnabled(toolContext?.agentSettings) && isWarehouseSqlEnabled(toolContext?.semanticLayerMode);
}

/**
 * Renders a dbt Charts board as the person looking at it: each of its queries runs under their table
 * access, column and row security, as any SQL they run.
 */
export async function renderBoardAsViewer(viewer: Viewer, request: BoardRequest): Promise<RenderedBoard> {
	return renderBoard(await buildChatlessToolContext({ ...viewer, querySource: 'story' }), request);
}

/** The board files of the project the person may read: none while dbt Charts is off or not installed. */
export async function listBoardFilesAsViewer(viewer: Viewer): Promise<BoardFile[]> {
	const toolContext = await buildChatlessToolContext({ ...viewer, querySource: 'story' });
	if (!canDrawBoards(toolContext)) {
		return [];
	}
	const { boards } = await requestDbtCharts<{ boards: ListedBoardFile[] }>('/dbt_charts/boards', {
		nao_project_folder: toolContext.projectFolder,
	}).catch((error) => {
		console.error('Failed to list the dbt Charts boards of a project', error);
		return { boards: [] };
	});
	return boards
		.filter((board) => isBoardFileAllowed(toolContext, board.path))
		.map(({ chart_types, updated_at, ...board }) => ({ ...board, chartTypes: chart_types, updatedAt: updated_at }));
}

export async function renderBoard(toolContext: AnyToolContext, request: BoardRequest): Promise<RenderedBoard> {
	if (!isDbtChartsEnabled(toolContext.agentSettings)) {
		return unrendered('dbt Charts is turned off in this project. An admin can turn it on in the agent settings.');
	}
	if (!isWarehouseSqlEnabled(toolContext.semanticLayerMode)) {
		return unrendered('Raw SQL on the warehouse is disabled in this project, so dbt Charts boards cannot run.');
	}
	if ('path' in request && !isBoardFileAllowed(toolContext, request.path)) {
		return unrendered(`There is no dbt Charts board at ${request.path}.`);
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
	const guide = await requestDbtCharts<{ body: string }>(`/dbt_charts/skills/${encodeURIComponent(page)}`);
	return guide.body;
}

type BoardGate = Pick<AnyToolContext, 'agentSettings' | 'semanticLayerMode'>;

/** dbt Charts is off until a project admin turns it on. */
function isDbtChartsEnabled(agentSettings: AgentSettings | null | undefined): boolean {
	return agentSettings?.dbtChartsEnabled === true;
}

type ListedBoardFile = Omit<BoardFile, 'chartTypes' | 'updatedAt'> & { chart_types: string[]; updated_at: string };

/** Calls a FastAPI route of dbt Charts that runs no SQL: a GET, or a POST when it takes a `body`. */
async function requestDbtCharts<T>(path: string, body?: Record<string, unknown>): Promise<T> {
	const response = await fetch(`http://localhost:${env.FASTAPI_PORT}${path}`, {
		method: body ? 'POST' : 'GET',
		headers: { 'Content-Type': 'application/json', 'X-Nao-Internal-Secret': env.BETTER_AUTH_SECRET },
		...(body && { body: JSON.stringify(body) }),
	});
	const result = await response.json().catch(() => ({ detail: response.statusText }));
	if (!response.ok) {
		throw new Error(typeof result.detail === 'string' ? result.detail : `dbt Charts could not answer ${path}.`);
	}
	return result;
}

/** A board file is a context file like any other: what hides the file from a person hides its board. */
function isBoardFileAllowed(toolContext: AnyToolContext, boardPath: string): boolean {
	const virtualPath = `/${boardPath}`;
	try {
		const canonical = resolveCanonicalProjectPath(virtualPath, toolContext.projectFolder);
		return isProjectContextPathAllowed(toolContext, virtualPath, canonical.virtualPath, 'file');
	} catch {
		return false;
	}
}

/** A board names the database of each of its queries, so their tag is rendered for every database of the project. */
function serializeBoardQueryTags({ projectFolder, sqlQueryTag }: AnyToolContext) {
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
