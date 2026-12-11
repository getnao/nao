// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedTableBlock } from '@nao/shared/story-segments';
import type { ReactNode } from 'react';
import type { StoryQuerySqlSource } from '@/contexts/story-query-sql';
import { StoryTableEmbed } from '@/components/side-panel/story-table-embed';
import { StoryEmbedDataProvider } from '@/contexts/story-embed-data';
import { StoryQuerySqlProvider } from '@/contexts/story-query-sql';

const mocks = vi.hoisted(() => ({ editedStory: null as { story: { chatId: string; storySlug: string } } | null }));

vi.mock('@/components/data-table-card', () => ({
	DataTableCard: ({ headerActions }: { headerActions?: ReactNode }) => <div>{headerActions}</div>,
}));
vi.mock('@/components/side-panel/story-chart-query', () => ({
	StoryChartQueryView: ({ queryId, source }: { queryId: string; source: StoryQuerySqlSource }) => (
		<div>
			SQL of {queryId} from {source.api.kind}
		</div>
	),
}));
vi.mock('@/contexts/story-chart-edit', () => ({ useStoryChartEdit: () => mocks.editedStory }));
vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/hooks/use-source-query', () => ({ useSourceQuery: () => ({ sourceData: undefined }) }));

const TABLE = { queryId: 'query_a', title: 'Orders' } as ParsedTableBlock;
const QUERY_DATA = { query_a: { columns: ['status'], data: [{ status: 'placed' }] } };
const SHARED_SOURCE = { api: { kind: 'shared', storyId: 'story_1' }, selections: {} } as StoryQuerySqlSource;
const EDITED_STORY = { story: { chatId: 'chat_1', storySlug: 'orders' } };

describe('StoryTableEmbed', () => {
	afterEach(() => {
		cleanup();
		mocks.editedStory = null;
	});

	it.each([
		['a story page', SHARED_SOURCE, null, 'shared'],
		['the story editor', null, EDITED_STORY, 'owned'],
	])('shows and hides the SQL behind the table in %s', (_, source, editedStory, kind) => {
		mocks.editedStory = editedStory;
		renderEmbed(source);

		fireEvent.click(screen.getByTitle('View SQL query'));
		expect(screen.getByText(`SQL of query_a from ${kind}`)).toBeTruthy();

		fireEvent.click(screen.getByTitle('Hide SQL query'));
		expect(screen.queryByText(`SQL of query_a from ${kind}`)).toBeNull();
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
