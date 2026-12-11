import { STORY_QUERY_ACCESS_DENIED_MESSAGE } from '@nao/shared/story-app';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	createStoryExecutionContext: vi.fn(),
	executeStoryQueries: vi.fn(),
	loadStorySqlQueries: vi.fn(),
}));

vi.mock('../../src/services/live-story', () => ({
	createStoryExecutionContext: mocks.createStoryExecutionContext,
	executeStoryQueries: mocks.executeStoryQueries,
	resultOrStoredRows: async (_scope: unknown, queryData: Record<string, unknown>, queryId: string) => {
		return queryData[queryId];
	},
	resolveStoryQueryScope: async (story: { chatId: string }) => ({
		projectId: 'project-1',
		ownerId: 'owner-1',
		chatId: story.chatId,
		loadSqlQueries: mocks.loadStorySqlQueries,
	}),
}));
vi.mock('../../src/services/story-sql-queries', () => ({ loadStorySqlQueries: mocks.loadStorySqlQueries }));

import { executeStoryQueryWithInputs } from '../../src/services/story-query-inputs';

const SAVED_SQL =
	'SELECT month, SUM(amount) AS revenue FROM orders WHERE 1 = 1 {% filter status %} AND status = {{ filters.status.sql }} {% endfilter %} GROUP BY 1';
const STORY = { id: 'story-1', chatId: 'chat-1' };
const VIEWER_CONTEXT = { toolContext: { userId: 'viewer-1' }, enforceExcludedColumns: true };

describe('executeStoryQueryWithInputs', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.loadStorySqlQueries.mockResolvedValue({ query_1: { sqlQuery: SAVED_SQL, adminMode: false } });
		mocks.createStoryExecutionContext.mockResolvedValue(VIEWER_CONTEXT);
		mocks.executeStoryQueries.mockResolvedValue({ query_1: { columns: ['revenue'], data: [{ revenue: 10 }] } });
	});

	it.each([{ rowSecurityUserId: undefined }, { rowSecurityUserId: 'owner-1' }])(
		're-runs the saved query as the viewer, with rows lent by $rowSecurityUserId',
		async ({ rowSecurityUserId }) => {
			await executeStoryQueryWithInputs(
				STORY,
				'query_1',
				{ filters: { status: 'completed' } },
				{ viewerId: 'viewer-1', rowSecurityUserId },
			);

			expect(mocks.loadStorySqlQueries).toHaveBeenCalledWith(STORY, ['query_1']);
			expect(mocks.createStoryExecutionContext).toHaveBeenCalledWith('chat-1', 'viewer-1', rowSecurityUserId);
			expect(mocks.executeStoryQueries.mock.calls[0][2].executionContext).toBe(VIEWER_CONTEXT);
			expect(mocks.executeStoryQueries.mock.calls[0][0]).toMatchObject({ ownerId: 'viewer-1' });
		},
	);

	it('finds the upstream queries of a local query among the queries saved with the story too', async () => {
		await executeStoryQueryWithInputs(
			STORY,
			'query_1',
			{ filters: { status: 'completed' } },
			{ viewerId: 'viewer-1' },
		);

		expect(mocks.executeStoryQueries.mock.calls[0][0].loadSqlQueries).toBe(mocks.loadStorySqlQueries);
	});

	it('fails when neither the chat nor the story keeps the query', async () => {
		mocks.loadStorySqlQueries.mockResolvedValue({});

		await expect(
			executeStoryQueryWithInputs(
				STORY,
				'query_1',
				{ filters: { status: 'completed' } },
				{ viewerId: 'viewer-1' },
			),
		).rejects.toThrow('Query query_1 not found in chat chat-1 nor saved with its story');
		expect(mocks.executeStoryQueries).not.toHaveBeenCalled();
	});

	it('fails with the access message when the viewer may not read the filtered query', async () => {
		mocks.executeStoryQueries.mockResolvedValue({ query_1: { columns: [], data: [], accessDenied: true } });

		await expect(
			executeStoryQueryWithInputs(
				STORY,
				'query_1',
				{ filters: { status: 'completed' } },
				{ viewerId: 'viewer-1' },
			),
		).rejects.toThrow(STORY_QUERY_ACCESS_DENIED_MESSAGE);
	});

	it('renders the filter blocks of the saved SQL with the quoted values', async () => {
		await executeStoryQueryWithInputs(STORY, 'query_1', { filters: { status: "it's" } }, { viewerId: 'viewer-1' });

		const { renderSql } = mocks.executeStoryQueries.mock.calls[0][2];
		expect(renderSql(SAVED_SQL)).toContain("AND status = 'it''s'");
	});

	it('hands parameters to semantic queries', async () => {
		await executeStoryQueryWithInputs(
			STORY,
			'query_1',
			{ params: { metric: 'revenue' } },
			{ viewerId: 'viewer-1' },
		);

		expect(mocks.executeStoryQueries.mock.calls[0][2].semanticBindings.parameterValues).toEqual({
			metric: 'revenue',
		});
	});
});
