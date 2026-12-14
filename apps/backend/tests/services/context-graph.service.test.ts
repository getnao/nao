import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import {
	getContextGraph,
	hashContextListing,
	loadContextGraph,
	refreshWatchedContextGraphs,
	stopContextGraphRefresh,
} from '../../src/services/context-graph.service';
import { clearNaoignoreCache } from '../../src/utils/tools';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const mocks = vi.hoisted(() => ({ getContextToolCalls: vi.fn() }));

vi.mock('../../src/queries/context-file-reads.queries', () => ({
	getContextToolCalls: mocks.getContextToolCalls,
}));

const createFolder = useTemporaryFolders();
const MINUTE_MS = 60_000;

describe('getContextGraph', () => {
	let projectFolder: string;

	beforeEach(() => {
		projectFolder = createFolder('context-graph-');
		fs.writeFileSync(path.join(projectFolder, 'RULES.md'), 'See docs/crm.md');
		fs.mkdirSync(path.join(projectFolder, 'docs'));
		fs.writeFileSync(path.join(projectFolder, 'docs/crm.md'), '');
		mocks.getContextToolCalls
			.mockReset()
			.mockResolvedValue([
				{ chatId: 'chat', toolName: 'read', toolInput: { file_path: '/docs/crm.md' }, toolOutput: null },
			]);
	});

	afterEach(async () => {
		await stopContextGraphRefresh();
		clearNaoignoreCache();
	});

	it('builds the graph in the background, with the usage of each node', async () => {
		expect(getContextGraph('project', projectFolder, 0).status).toBe('building');
		await refreshWatchedContextGraphs(0);

		const state = getContextGraph('project', projectFolder, 0);

		expect(state.status).toBe('ready');
		expect(state.graph?.edges).toContainEqual(
			expect.objectContaining({ source: 'file:/RULES.md', target: 'file:/docs/crm.md', kind: 'path' }),
		);
		expect(state.graph?.nodes.find((node) => node.id === 'file:/docs/crm.md')?.usage).toEqual({
			read: 1,
			chats: 1,
		});
	});

	it('rebuilds only when the listing hash changes, and recounts usage every five minutes', async () => {
		getContextGraph('project', projectFolder, 0);
		await refreshWatchedContextGraphs(0);
		const firstGraph = getContextGraph('project', projectFolder, 0).graph;

		await refreshWatchedContextGraphs(MINUTE_MS);
		expect(getContextGraph('project', projectFolder, MINUTE_MS).builtAt).toEqual(new Date(0));
		expect(mocks.getContextToolCalls).toHaveBeenCalledTimes(1);

		fs.writeFileSync(path.join(projectFolder, 'docs/new.md'), 'Back to RULES.md');
		await refreshWatchedContextGraphs(6 * MINUTE_MS);

		const state = getContextGraph('project', projectFolder, 6 * MINUTE_MS);
		expect(state.builtAt).toEqual(new Date(6 * MINUTE_MS));
		expect(state.graph?.nodes.length).toBe((firstGraph?.nodes.length ?? 0) + 1);
		expect(mocks.getContextToolCalls).toHaveBeenCalledTimes(2);
	});

	it('shows the first graph before adding the dbt models', async () => {
		fs.writeFileSync(path.join(projectFolder, 'stg_orders.sql'), 'select 1');
		let releaseSecondCount = () => {};
		mocks.getContextToolCalls
			.mockResolvedValueOnce([])
			.mockImplementationOnce(() => new Promise((resolve) => (releaseSecondCount = () => resolve([]))));
		getContextGraph('project', projectFolder, 0);
		const refreshing = refreshWatchedContextGraphs(0);
		await vi.waitFor(() => expect(mocks.getContextToolCalls).toHaveBeenCalledTimes(2));

		const first = getContextGraph('project', projectFolder, 0);
		releaseSecondCount();
		await refreshing;
		const full = getContextGraph('project', projectFolder, 0);

		expect(first.addingDbtModels).toBe(true);
		expect(first.graph?.nodes.map((node) => node.id)).not.toContain('table:stg_orders');
		expect(full.addingDbtModels).toBe(false);
		expect(full.graph?.nodes.map((node) => node.id)).toContain('table:stg_orders');
	});

	it('waits for the first build when the agent loads the graph', async () => {
		const state = await loadContextGraph('project', projectFolder, 0);

		expect(state.status).toBe('ready');
		expect(state.graph?.nodes.map((node) => node.id)).toContain('file:/docs/crm.md');
	});

	it('stops watching a project nobody looked at for half an hour', async () => {
		getContextGraph('project', projectFolder, 0);
		await refreshWatchedContextGraphs(0);

		await refreshWatchedContextGraphs(31 * MINUTE_MS);

		expect(getContextGraph('project', projectFolder, 31 * MINUTE_MS).status).toBe('building');
	});
});

describe('hashContextListing', () => {
	it('ignores the listing order and changes with a file size or modification time', () => {
		const file = { file: 'RULES.md', size: 10, mtimeMs: 1 };
		const other = { file: 'docs/crm.md', size: 3, mtimeMs: 1 };

		expect(hashContextListing([file, other])).toBe(hashContextListing([other, file]));
		expect(hashContextListing([file])).not.toBe(hashContextListing([{ ...file, size: 11 }]));
		expect(hashContextListing([file])).not.toBe(hashContextListing([{ ...file, mtimeMs: 2 }]));
	});
});
