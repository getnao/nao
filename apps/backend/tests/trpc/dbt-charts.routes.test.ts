import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ listBoardFilesAsViewer: vi.fn(), renderBoardAsViewer: vi.fn() }));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', orgId: 'org-id', name: 'Project', path: null })),
	getUserRoleInProject: vi.fn(async () => 'viewer'),
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	resolveSeatedProjectRole: async (_project: unknown, _userId: string, role: unknown) => role,
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
}));
vi.mock('../../src/services/dbt-charts.service', () => mocks);

import { dbtChartsRoutes } from '../../src/trpc/dbt-charts.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const caller = createTestCaller(router({ dbtCharts: router(dbtChartsRoutes) }));

const MEMBER = { projectId: 'project-id', userId: 'user-id' };

describe('dbtCharts.render', () => {
	it.each([
		{ source: 'its YAML', board: { board: 'title: Orders' } },
		{ source: 'its file in the project', board: { path: 'repos/shop/charts/orders.yml' } },
	])('renders the page of a board given by $source, for the member calling it', async ({ board }) => {
		const rendered = { output: '<html>board</html>', errors: [], warnings: [] };
		mocks.renderBoardAsViewer.mockResolvedValue(rendered);

		await expect(caller.dbtCharts.render({ ...board, variables: { region: 'west' } })).resolves.toEqual(rendered);

		expect(mocks.renderBoardAsViewer).toHaveBeenCalledWith(MEMBER, {
			...board,
			variables: { region: 'west' },
			format: 'html',
		});
	});
});

describe('dbtCharts.listBoardFiles', () => {
	it('lists the board files of the project of the member calling it', async () => {
		const boardFiles = [{ path: 'charts/orders.yml', title: 'Orders', notes: '', chartTypes: [], updatedAt: '' }];
		mocks.listBoardFilesAsViewer.mockResolvedValue(boardFiles);

		await expect(caller.dbtCharts.listBoardFiles()).resolves.toEqual(boardFiles);

		expect(mocks.listBoardFilesAsViewer).toHaveBeenCalledWith(MEMBER);
	});
});
