// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedTableBlock } from '@nao/shared/story-segments';
import type { ReactNode } from 'react';
import type { StoryQuerySqlSource } from '@/contexts/story-query-sql';
import { StoryTableEmbed } from '@/components/side-panel/story-table-embed';
import { StoryEmbedDataProvider } from '@/contexts/story-embed-data';
import { StoryQuerySqlProvider } from '@/contexts/story-query-sql';

vi.mock('@/components/data-table-card', () => ({
	DataTableCard: ({ headerActions }: { headerActions?: ReactNode }) => <div>{headerActions}</div>,
}));
vi.mock('@/components/side-panel/story-chart-query', () => ({
	StoryChartQueryView: ({ queryId }: { queryId: string }) => <div>SQL of {queryId}</div>,
}));
vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/hooks/use-source-query', () => ({ useSourceQuery: () => ({ sourceData: undefined }) }));

const TABLE = { queryId: 'query_a', title: 'Orders' } as ParsedTableBlock;
const QUERY_DATA = { query_a: { columns: ['status'], data: [{ status: 'placed' }] } };
const SQL_SOURCE = { api: { kind: 'shared', storyId: 'story_1' }, selections: {} } as StoryQuerySqlSource;

describe('StoryTableEmbed', () => {
	afterEach(cleanup);

	it('shows and hides the SQL behind the table', () => {
		renderEmbed(SQL_SOURCE);

		fireEvent.click(screen.getByTitle('View SQL query'));
		expect(screen.getByText('SQL of query_a')).toBeTruthy();

		fireEvent.click(screen.getByTitle('Hide SQL query'));
		expect(screen.queryByText('SQL of query_a')).toBeNull();
	});

	it('has no SQL button outside a story that can serve its queries', () => {
		renderEmbed(null);

		expect(screen.queryByTitle('View SQL query')).toBeNull();
	});
});

function renderEmbed(source: StoryQuerySqlSource | null) {
	render(
		<StoryQuerySqlProvider value={source}>
			<StoryEmbedDataProvider value={QUERY_DATA}>
				<StoryTableEmbed table={TABLE} />
			</StoryEmbedDataProvider>
		</StoryQuerySqlProvider>,
	);
}
