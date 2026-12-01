import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ renderBoardAsViewer: vi.fn() }));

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
vi.mock('../../src/services/dbt-charts.service', () => ({ renderBoardAsViewer: mocks.renderBoardAsViewer }));

import { dbtChartsRoutes } from '../../src/trpc/dbt-charts.routes';
import { router } from '../../src/trpc/trpc';
import { createTestCaller } from '../helpers/trpc-caller';

const caller = createTestCaller(router({ dbtCharts: router(dbtChartsRoutes) }));

describe('dbtCharts.render', () => {
	it('renders the page of the board for the member calling it, in their project', async () => {
		const rendered = { output: '<html>board</html>', errors: [], warnings: [] };
		mocks.renderBoardAsViewer.mockResolvedValue(rendered);

		await expect(
			caller.dbtCharts.render({ board: 'title: Orders', variables: { region: 'west' } }),
		).resolves.toEqual(rendered);

		expect(mocks.renderBoardAsViewer).toHaveBeenCalledWith(
			{ projectId: 'project-id', userId: 'user-id' },
			{ board: 'title: Orders', variables: { region: 'west' }, format: 'html' },
		);
	});
});
