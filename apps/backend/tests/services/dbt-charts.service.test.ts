import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	buildChatlessToolContext: vi.fn(),
	resolveExcludedColumnEnforcement: vi.fn(),
}));

vi.mock('../../src/services/agent', () => ({ buildChatlessToolContext: mocks.buildChatlessToolContext }));
vi.mock('../../src/services/excluded-columns.service', () => ({
	resolveExcludedColumnEnforcement: mocks.resolveExcludedColumnEnforcement,
}));

import {
	canDrawBoards,
	listBoardFilesAsViewer,
	readBoardGuide,
	renderBoardAsViewer,
	reportStoryBoards,
} from '../../src/services/dbt-charts.service';
import { useTemporaryFolders } from '../helpers/temporary-folders';
import { createToolContext } from '../helpers/tool-context';

const VIEWER = { projectId: 'project-1', userId: 'viewer-1' };
const ORDERS_TABLE = { databaseType: 'duckdb', database: 'shop', schema: 'main', table: 'orders' };
const VIEWER_CONTEXT = createToolContext({
	...VIEWER,
	agentSettings: { dbtChartsEnabled: true },
	warehouseTableAccess: { enforced: true, strict: true, tables: [ORDERS_TABLE] },
	warehouseColumnSecurity: {
		enforced: true,
		tables: [{ ...ORDERS_TABLE, restrictedColumns: ['cost'], access: 'restricted', deniedColumns: ['cost'] }],
	},
	warehouseRowSecurity: {
		enforced: true,
		tables: [{ ...ORDERS_TABLE, constraintColumns: ['region'], access: 'predicate', predicate: "region = 'west'" }],
	},
});
const EMPTY_TAG_VARIABLES = { user_id: '', user_email: '', user_groups: '', project_id: '', chat_id: '' };
const RENDERED = { output: '<html>board</html>', errors: [], warnings: [] };
const STORY = [
	'# Orders',
	'```dbt-charts',
	'title: First',
	'```',
	'```sql',
	'SELECT 1',
	'```',
	'````dbt-charts',
	'title: Second',
	'````',
].join('\n');

const createTemporaryFolder = useTemporaryFolders();
const fetchMock = vi.fn<(url: string, init: RequestInit) => Promise<Response>>();
const sentBody = (call = 0) => JSON.parse(String(fetchMock.mock.calls[call][1].body));

beforeEach(() => {
	vi.clearAllMocks();
	vi.stubGlobal('fetch', fetchMock);
	fetchMock.mockImplementation(async () => Response.json(RENDERED));
	mocks.buildChatlessToolContext.mockResolvedValue(VIEWER_CONTEXT);
	mocks.resolveExcludedColumnEnforcement.mockResolvedValue(true);
});

afterEach(() => {
	vi.unstubAllGlobals();
});

describe('renderBoardAsViewer', () => {
	it('sends the board with the access of the person looking at it', async () => {
		const request = { board: 'title: Orders', variables: { region: 'west' }, format: 'html' as const };

		await expect(renderBoardAsViewer(VIEWER, request)).resolves.toEqual(RENDERED);

		expect(mocks.buildChatlessToolContext).toHaveBeenCalledWith({ ...VIEWER, querySource: 'story' });
		expect(fetchMock.mock.calls[0][0]).toMatch(/\/dbt_charts\/render$/);
		expect(sentBody()).toMatchObject({
			...request,
			enforce_excluded_columns: true,
			table_access: {
				enforced: true,
				tables: [{ database_type: 'duckdb', database: 'shop', schema: 'main', table: 'orders' }],
			},
			column_security: { enforced: true, tables: [expect.objectContaining({ denied_columns: ['cost'] })] },
			row_security: { enforced: true, tables: [expect.objectContaining({ predicate: "region = 'west'" })] },
		});
	});

	it('tags the queries of the board with the database each one runs on', async () => {
		const projectFolder = createTemporaryFolder('nao-board-tags-');
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			'databases:\n  - name: shop\n    type: duckdb\n  - name: lake\n    type: duckdb\n',
		);
		mocks.buildChatlessToolContext.mockResolvedValue({
			...VIEWER_CONTEXT,
			projectFolder,
			sqlQueryTag: {
				config: { template: 'nao {{ database_id }}', position: 'end' },
				variables: { ...EMPTY_TAG_VARIABLES, source: 'story' },
				defaultDatabaseId: '',
			},
		});

		await renderBoardAsViewer(VIEWER, { board: 'title: Orders', format: 'html' });

		expect(sentBody().query_tags).toEqual({
			shop: { comment: 'nao shop', position: 'end' },
			lake: { comment: 'nao lake', position: 'end' },
		});
	});

	it.each([
		{ project: 'whose admin has not turned dbt Charts on', context: { agentSettings: null }, reason: 'turned off' },
		{
			project: 'where raw SQL on the warehouse is disabled',
			context: { semanticLayerMode: 'exclusive' as const },
			reason: 'disabled',
		},
	])('does not run a board in a project $project', async ({ context, reason }) => {
		mocks.buildChatlessToolContext.mockResolvedValue({ ...VIEWER_CONTEXT, ...context });

		const rendered = await renderBoardAsViewer(VIEWER, { board: 'title: Orders', format: 'html' });

		expect(rendered).toMatchObject({ output: null, errors: [expect.stringContaining(reason)] });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('reports why the board could not be rendered at all', async () => {
		fetchMock.mockResolvedValue(Response.json({ detail: 'dbt Charts is not installed' }, { status: 501 }));

		const rendered = await renderBoardAsViewer(VIEWER, { board: 'title: Orders', format: 'html' });

		expect(rendered).toMatchObject({ output: null, errors: [expect.stringContaining('not installed')] });
	});
});

describe('board files', () => {
	const SHOP_BOARD = 'repos/shop/charts/revenue.yml';
	const LISTED = ['charts/top.yml', SHOP_BOARD].map((path) => ({
		path,
		title: 'Revenue',
		notes: '',
		chart_types: ['line'],
		updated_at: '2026-12-01T10:00:00+00:00',
	}));

	/** A viewer whose group only reads the `repos/shop` folder of a project that holds both listed boards. */
	function viewerOfTheShopRepository() {
		const projectFolder = createTemporaryFolder('nao-board-files-');
		for (const board of LISTED) {
			fs.mkdirSync(path.dirname(path.join(projectFolder, board.path)), { recursive: true });
			fs.writeFileSync(path.join(projectFolder, board.path), 'title: Revenue\n');
		}
		return {
			...VIEWER_CONTEXT,
			projectFolder,
			filesContextAccess: {
				enforced: true as const,
				access: { mode: 'restricted' as const, grants: [{ kind: 'folder' as const, path: 'repos/shop' }] },
			},
		};
	}

	it('lists the boards of the project whose file the person may read', async () => {
		const context = viewerOfTheShopRepository();
		mocks.buildChatlessToolContext.mockResolvedValue(context);
		fetchMock.mockResolvedValue(Response.json({ boards: LISTED }));

		await expect(listBoardFilesAsViewer(VIEWER)).resolves.toEqual([
			{
				path: SHOP_BOARD,
				title: 'Revenue',
				notes: '',
				chartTypes: ['line'],
				updatedAt: '2026-12-01T10:00:00+00:00',
			},
		]);
		expect(fetchMock.mock.calls[0][0]).toMatch(/\/dbt_charts\/boards$/);
		expect(sentBody()).toEqual({ nao_project_folder: context.projectFolder });
	});

	it.each([
		{ project: 'whose admin has not turned dbt Charts on', context: { agentSettings: null } },
		{ project: 'where raw SQL on the warehouse is disabled', context: { semanticLayerMode: 'exclusive' as const } },
	])('does not look for boards in a project $project', async ({ context }) => {
		mocks.buildChatlessToolContext.mockResolvedValue({ ...VIEWER_CONTEXT, ...context });

		await expect(listBoardFilesAsViewer(VIEWER)).resolves.toEqual([]);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('lists no board when the server has no dbt Charts installed', async () => {
		fetchMock.mockResolvedValue(Response.json({ detail: 'dbt Charts is not installed' }, { status: 501 }));
		const logged = vi.spyOn(console, 'error').mockImplementation(() => {});

		await expect(listBoardFilesAsViewer(VIEWER)).resolves.toEqual([]);
		expect(logged).toHaveBeenCalledOnce();
		logged.mockRestore();
	});

	it.each([
		{ board: SHOP_BOARD, rendering: 'renders', expected: RENDERED, requests: 1 },
		{ board: 'charts/top.yml', rendering: 'does not render', expected: { output: null }, requests: 0 },
	])('$rendering the board file $board for a person who only reads repos/shop', async (row) => {
		mocks.buildChatlessToolContext.mockResolvedValue(viewerOfTheShopRepository());

		const rendered = await renderBoardAsViewer(VIEWER, { path: row.board, format: 'html' });

		expect(rendered).toMatchObject(row.expected);
		expect(fetchMock).toHaveBeenCalledTimes(row.requests);
		expect(fetchMock.mock.calls.map(([, init]) => JSON.parse(String(init.body)).path)).toEqual(
			row.requests ? [row.board] : [],
		);
	});
});

describe('canDrawBoards', () => {
	it.each([
		{ run: 'with dbt Charts on', context: { agentSettings: { dbtChartsEnabled: true } }, expected: true },
		{ run: 'with dbt Charts off', context: { agentSettings: { dbtChartsEnabled: false } }, expected: false },
		{ run: 'with no agent settings', context: { agentSettings: null }, expected: false },
		{
			run: 'where raw SQL may not reach the warehouse',
			context: { agentSettings: { dbtChartsEnabled: true }, semanticLayerMode: 'exclusive' as const },
			expected: false,
		},
	])('is $expected $run', ({ context, expected }) => {
		expect(canDrawBoards(createToolContext(context))).toBe(expected);
	});
});

describe('reportStoryBoards', () => {
	it('renders each board fenced in the story as text, and nothing else', async () => {
		fetchMock
			.mockResolvedValueOnce(Response.json({ output: '# First', errors: [], warnings: ['WARN-STYLE'] }))
			.mockResolvedValueOnce(Response.json({ output: null, errors: ['ERR-YAML-SYNTAX'], warnings: [] }));

		const reports = await reportStoryBoards(VIEWER_CONTEXT, STORY);

		expect(reports).toEqual(['# First\nWARN-STYLE', 'ERR-YAML-SYNTAX']);
		expect([sentBody(0), sentBody(1)]).toMatchObject([
			{ board: 'title: First\n', format: 'text' },
			{ board: 'title: Second\n', format: 'text' },
		]);
	});
});

describe('readBoardGuide', () => {
	it('returns the page dbt Charts ships', async () => {
		fetchMock.mockResolvedValue(Response.json({ body: '# dbt Charts' }));

		await expect(readBoardGuide('chart')).resolves.toBe('# dbt Charts');
		expect(fetchMock.mock.calls[0][0]).toMatch(/\/dbt_charts\/skills\/chart$/);
	});

	it('fails with the reason when the page cannot be served', async () => {
		fetchMock.mockResolvedValue(Response.json({ detail: 'dbt Charts is not installed' }, { status: 501 }));

		await expect(readBoardGuide('chart')).rejects.toThrow('dbt Charts is not installed');
	});
});
