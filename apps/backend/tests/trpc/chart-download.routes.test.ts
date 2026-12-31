import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	getChartOwnerInfo: vi.fn(),
	getDisplayConfigByToolCallId: vi.fn(),
	getExecuteSqlPartByQueryIdInChat: vi.fn(),
	getStoredTableQuery: vi.fn(),
	getUserRoleInProject: vi.fn(),
	getTableTotalsOptions: vi.fn(),
	calculateTableTotals: vi.fn(),
	canUserViewChatContent: vi.fn(),
	generateChartImage: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({
		id: 'attacker-project',
		orgId: 'attacker-org',
		name: 'Mine',
		path: null,
	})),
	getUserRoleInProject: mocks.getUserRoleInProject,
	getDisplaySettings: vi.fn(async () => ({ dateFormat: 'YYYY-MM-DD' })),
}));
vi.mock('../../src/queries/chart-image', () => ({
	getChartOwnerInfo: mocks.getChartOwnerInfo,
	getDisplayConfigByToolCallId: mocks.getDisplayConfigByToolCallId,
	updateChartConfig: vi.fn(),
}));
vi.mock('../../src/queries/execute-sql.queries', () => ({
	getExecuteSqlPartByQueryIdInChat: mocks.getExecuteSqlPartByQueryIdInChat,
	getStoredTableQuery: mocks.getStoredTableQuery,
}));
vi.mock('../../src/services/table-totals.service', () => ({
	getTableTotalsOptions: mocks.getTableTotalsOptions,
	calculateTableTotals: mocks.calculateTableTotals,
}));
vi.mock('../../src/utils/chat-access', () => ({ canUserViewChatContent: mocks.canUserViewChatContent }));
vi.mock('../../src/components/generate-chart', () => ({ generateChartImage: mocks.generateChartImage }));
vi.mock('../../src/utils/analytics-event', () => ({ logAnalyticsEvent: vi.fn() }));

import { chartRoutes } from '../../src/trpc/chart.routes';
import { router } from '../../src/trpc/trpc';

const testRouter = router(chartRoutes);
const CALLER_ID = 'attacker-id';
const caller = createTestCaller(testRouter, { userId: CALLER_ID, selectedProjectId: 'attacker-project' });
const CHART_CONFIG = {
	chart_type: 'bar',
	query_id: 'query-1',
	x_axis_key: 'month',
	series: [{ data_key: 'revenue' }],
	title: 'Revenue',
};

describe('chart.download', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUserRoleInProject.mockResolvedValue('admin');
		mocks.getChartOwnerInfo.mockResolvedValue({
			projectId: 'victim-project',
			userId: 'victim',
			chatId: 'victim-chat',
		});
		mocks.getDisplayConfigByToolCallId.mockResolvedValue(CHART_CONFIG);
		mocks.getExecuteSqlPartByQueryIdInChat.mockResolvedValue({
			toolOutput: { data: [{ month: 'Jan', revenue: 1 }] },
		});
		mocks.generateChartImage.mockReturnValue(Buffer.from('png'));
	});

	it("refuses a chart from a chat the caller can't open", async () => {
		mocks.canUserViewChatContent.mockResolvedValue(false);

		await expect(caller.download({ toolCallId: 'victim-tool-call' })).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
		expect(mocks.canUserViewChatContent).toHaveBeenCalledWith('victim-chat', 'victim-project', CALLER_ID);
		expect(mocks.getExecuteSqlPartByQueryIdInChat).not.toHaveBeenCalled();
		expect(mocks.generateChartImage).not.toHaveBeenCalled();
	});

	it("refuses a chart whose query isn't in the chart's own chat", async () => {
		mocks.canUserViewChatContent.mockResolvedValue(true);
		mocks.getExecuteSqlPartByQueryIdInChat.mockResolvedValue(null);

		await expect(caller.download({ toolCallId: 'own-tool-call' })).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
		expect(mocks.getExecuteSqlPartByQueryIdInChat).toHaveBeenCalledWith('victim-chat', 'query-1');
		expect(mocks.generateChartImage).not.toHaveBeenCalled();
	});

	it('renders a chart the caller can view from its own chat data', async () => {
		mocks.canUserViewChatContent.mockResolvedValue(true);

		await expect(caller.download({ toolCallId: 'own-tool-call' })).resolves.toBe(
			Buffer.from('png').toString('base64'),
		);
		expect(mocks.generateChartImage).toHaveBeenCalledWith(
			expect.objectContaining({ data: [{ month: 'Jan', revenue: 1 }] }),
		);
	});
});

describe('chart table totals', () => {
	const input = { toolCallId: 'table-call', sourceToolCallId: 'query-call' };
	const currentRevision = '7bd66446-fe9d-4ed6-a2fc-4dc28ffebbcd';
	const sourceQuery = {
		toolCallId: input.sourceToolCallId,
		sqlQuery: 'SELECT amount FROM main.orders',
		databaseId: 'warehouse',
		dialect: 'duckdb',
		columns: ['amount'],
		adminMode: false,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.getChartOwnerInfo.mockResolvedValue({
			projectId: 'table-project',
			userId: 'table-owner',
			chatId: 'table-chat',
		});
		mocks.canUserViewChatContent.mockResolvedValue(true);
		mocks.getDisplayConfigByToolCallId.mockResolvedValue({
			chart_type: 'table',
			query_id: 'query-orders',
			show_totals: true,
		});
		mocks.getStoredTableQuery.mockResolvedValue(sourceQuery);
		mocks.getTableTotalsOptions.mockResolvedValue({
			summable_columns: ['amount'],
			can_total_all_matching_rows: true,
		});
	});

	it('checks only the saved query linked to the readable table', async () => {
		await expect(caller.getTableTotalsOptions(input)).resolves.toEqual({
			summable_columns: ['amount'],
			can_total_all_matching_rows: true,
		});
		expect(mocks.canUserViewChatContent).toHaveBeenCalledWith('table-chat', 'table-project', CALLER_ID);
		expect(mocks.getStoredTableQuery).toHaveBeenCalledWith('table-chat', 'query-orders');
		expect(mocks.getTableTotalsOptions).toHaveBeenCalledWith('table-project', sourceQuery);
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
	});

	it.each(['unreadable chat', 'non-table chart', 'different source query'])('rejects a %s', async (scenario) => {
		switch (scenario) {
			case 'unreadable chat':
				mocks.canUserViewChatContent.mockResolvedValue(false);
				break;
			case 'non-table chart':
				mocks.getDisplayConfigByToolCallId.mockResolvedValue(CHART_CONFIG);
				break;
			case 'different source query':
				mocks.getStoredTableQuery.mockResolvedValue({ ...sourceQuery, toolCallId: 'different-call' });
				break;
		}
		await expect(caller.getTableTotalsOptions(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		await expect(caller.calculateTableTotals(input)).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(mocks.getTableTotalsOptions).not.toHaveBeenCalled();
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
	});

	it('does not let a reader recalculate totals against the warehouse', async () => {
		await expect(caller.calculateTableTotals(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
	});

	it.each(['viewer', null])('does not run warehouse totals for an owner with current role %s', async (role) => {
		mocks.getChartOwnerInfo.mockResolvedValue({
			projectId: 'table-project',
			userId: CALLER_ID,
			chatId: 'table-chat',
		});
		mocks.getUserRoleInProject.mockResolvedValue(role);

		await expect(caller.calculateTableTotals(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.getUserRoleInProject).toHaveBeenCalledWith('table-project', CALLER_ID);
		expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
		await expect(caller.getTableTotalsOptions(input)).resolves.toMatchObject({ summable_columns: ['amount'] });
	});

	it.each([undefined, '542b8232-c313-4cb0-97ce-ccf2f5007707'])(
		'rejects a stale query revision %s even when the tool call is unchanged',
		async (revision) => {
			mocks.getChartOwnerInfo.mockResolvedValue({
				projectId: 'table-project',
				userId: CALLER_ID,
				chatId: 'table-chat',
			});
			mocks.getStoredTableQuery.mockResolvedValue({ ...sourceQuery, revision: currentRevision });

			await expect(caller.getTableTotalsOptions({ ...input, revision })).rejects.toMatchObject({
				code: 'CONFLICT',
			});
			await expect(caller.calculateTableTotals({ ...input, revision })).rejects.toMatchObject({
				code: 'CONFLICT',
			});
			expect(mocks.getTableTotalsOptions).not.toHaveBeenCalled();
			expect(mocks.calculateTableTotals).not.toHaveBeenCalled();
		},
	);

	it('uses the owner and the table’s saved query to calculate matching totals', async () => {
		const owner = { projectId: 'table-project', userId: CALLER_ID, chatId: 'table-chat' };
		const currentQuery = { ...sourceQuery, revision: currentRevision };
		mocks.getChartOwnerInfo.mockResolvedValue(owner);
		mocks.getStoredTableQuery.mockResolvedValue(currentQuery);
		const result = { count: '120', sums: [['amount', '123456789012345.68']] };
		mocks.calculateTableTotals.mockResolvedValue(result);

		await expect(caller.calculateTableTotals({ ...input, revision: currentRevision })).resolves.toEqual(result);
		expect(mocks.calculateTableTotals).toHaveBeenCalledExactlyOnceWith(owner, currentQuery);
	});
});
