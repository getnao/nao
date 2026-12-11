// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ParsedTableBlock } from '@nao/shared/story-segments';
import type { ReactNode } from 'react';
import type { StoryQuerySqlSource } from '@/contexts/story-query-sql';
import { StoryTableEmbed } from '@/components/side-panel/story-table-embed';
import { StoryEmbedDataProvider } from '@/contexts/story-embed-data';
import { StoryQuerySqlProvider } from '@/contexts/story-query-sql';

const mocks = vi.hoisted(() => ({
	editedStory: null as { story: { chatId: string; storySlug: string } } | null,
	tableEdit: null as { saveTable: (rawTag: string, config: unknown) => Promise<void>; isSaving: boolean } | null,
}));

vi.mock('@/components/data-table-card', () => ({
	DataTableCard: ({
		headerActions,
		columns,
		columnLabels,
		data,
	}: {
		headerActions?: ReactNode;
		columns: string[];
		columnLabels?: Record<string, string>;
		data: Record<string, unknown>[];
	}) => (
		<div>
			{headerActions}
			<table>
				<thead>
					<tr>
						{columns.map((column) => (
							<th key={column}>{columnLabels?.[column] ?? column}</th>
						))}
					</tr>
				</thead>
				<tbody>
					{data.map((row, index) => (
						<tr key={index}>
							{columns.map((column) => (
								<td key={column}>{String(row[column])}</td>
							))}
						</tr>
					))}
				</tbody>
			</table>
		</div>
	),
}));
vi.mock('@/components/side-panel/story-chart-query', () => ({
	StoryChartQueryView: ({ queryId, source }: { queryId: string; source: StoryQuerySqlSource }) => (
		<div>
			SQL of {queryId} from {source.api.kind}
		</div>
	),
}));
vi.mock('@/contexts/story-chart-edit', () => ({ useStoryChartEdit: () => mocks.editedStory }));
vi.mock('@/contexts/story-table-edit', () => ({ useStoryTableEdit: () => mocks.tableEdit }));
vi.mock('@/components/tool-calls/display-table-edit-dialog', () => ({
	TableFormatEditDialog: ({ onSave }: { onSave: (formats: object) => void }) => (
		<button onClick={() => onSave({ orders: { type: 'color-scale' } })}>Save formatting</button>
	),
}));
vi.mock('@/main', () => ({ trpc: {} }));
vi.mock('@/hooks/use-source-query', () => ({ useSourceQuery: () => ({ sourceData: undefined }) }));

const TABLE = { queryId: 'query_a', title: 'Orders' } as ParsedTableBlock;
const QUERY_DATA = {
	query_a: {
		columns: ['status', 'orders'],
		data: [
			{ status: 'placed', orders: 4 },
			{ status: 'shipped', orders: 9 },
			{ status: 'returned', orders: 1 },
		],
	},
};
const SHARED_SOURCE = { api: { kind: 'shared', storyId: 'story_1' }, selections: {} } as StoryQuerySqlSource;
const EDITED_STORY = { story: { chatId: 'chat_1', storySlug: 'orders' } };

describe('StoryTableEmbed', () => {
	afterEach(() => {
		cleanup();
		mocks.editedStory = null;
		mocks.tableEdit = null;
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

	it('shows the columns, headers, sort and limit of the story table', () => {
		renderEmbed(null, {
			...TABLE,
			columns: [{ key: 'orders', label: 'Orders' }, { key: 'status' }],
			sort: { column: 'orders', direction: 'desc' },
			limit: 2,
		});

		const cells = [...document.querySelectorAll('tr')].map((row) =>
			[...row.querySelectorAll('th, td')].map((cell) => cell.textContent),
		);
		expect(cells).toEqual([
			['Orders', 'status'],
			['9', 'shipped'],
			['4', 'placed'],
		]);
	});

	it('saves formatting over the table as written, keeping story parameters in its columns', () => {
		const saveTable = vi.fn(async () => undefined);
		mocks.tableEdit = { saveTable, isSaving: false };
		const rawTag =
			'<table query_id="query_a" columns="status, {{ params.metric }}" sort="{{ params.metric }}:desc" />';

		renderEmbed(null, {
			...TABLE,
			columns: [{ key: 'status' }, { key: 'orders' }],
			sort: { column: 'orders', direction: 'desc' },
			rawTag,
		});
		fireEvent.click(screen.getByText('Save formatting'));

		expect(saveTable).toHaveBeenCalledWith(rawTag, {
			query_id: 'query_a',
			title: undefined,
			columns: [{ key: 'status' }, { key: '{{ params.metric }}' }],
			sort: { column: '{{ params.metric }}', direction: 'desc' },
			limit: undefined,
			conditional_formats: { orders: { type: 'color-scale' } },
		});
	});

	it('has no SQL button outside a story that can serve its queries', () => {
		renderEmbed(null);

		expect(screen.queryByTitle('View SQL query')).toBeNull();
	});
});

function renderEmbed(source: StoryQuerySqlSource | null, table = TABLE) {
	render(
		<StoryQuerySqlProvider value={source}>
			<StoryEmbedDataProvider value={QUERY_DATA}>
				<StoryTableEmbed table={table} />
			</StoryEmbedDataProvider>
		</StoryQuerySqlProvider>,
	);
}
