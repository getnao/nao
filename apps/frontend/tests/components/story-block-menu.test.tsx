// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver, stubScrollIntoView } from '../helpers/browser-stubs';
import type { StoryBlockEditPayload, StoryBlockMenuRequest } from '@nao/shared/story-app';
import { StoryBlockMenu } from '@/components/story-block-menu';

vi.mock('@/hooks/use-date-format', () => ({ useDateFormat: () => null }));
vi.mock('@/lib/sql-highlighter', () => ({ tokenizeSql: () => new Promise(() => {}) }));
vi.mock('@/components/tool-calls/display-table', () => ({
	TableDisplay: ({ columns }: { columns: string[] }) => <p>table of {columns.join()}</p>,
}));

const EDIT: StoryBlockEditPayload = {
	block: { component: 'KpiCard', props: {} },
	config: { query_id: 'q1', chart_type: 'kpi_card', title: 'Revenue', x_axis_key: '', x_axis_type: null, series: [] },
	columns: ['amount'],
	rows: [{ amount: 12 }],
	colors: { palette: [], resolved: {} },
};
const REQUEST: StoryBlockMenuRequest = {
	block: { kind: 'kpi', title: 'Revenue', queryId: 'q1' },
	anchor: { x: 0, y: 0 },
	columns: ['amount'],
	rows: [{ amount: 12 }],
	edit: EDIT,
};
const loadSql = async () => 'select amount from sales';

describe('StoryBlockMenu', () => {
	beforeEach(() => {
		stubResizeObserver();
		stubScrollIntoView();
	});
	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
	});

	it.each([
		{ item: 'View data', view: 'data' },
		{ item: 'View SQL query', view: 'query' },
		{ item: 'Edit chart', view: 'chart' },
	])('opens the editor on "$view" from "$item" when the editor shows the query', ({ item, view }) => {
		const onEdit = vi.fn();
		render(
			<StoryBlockMenu request={REQUEST} onClose={vi.fn()} loadSql={loadSql} onEdit={onEdit} editorShowsQuery />,
		);

		fireEvent.click(screen.getByRole('menuitem', { name: item }));

		expect(onEdit).toHaveBeenCalledWith(EDIT, view);
	});

	it.each([
		{ item: 'View data', shown: 'table of amount' },
		{ item: 'View SQL query', shown: 'select amount from sales' },
	])('shows "$item" in a read-only dialog to someone who cannot edit', async ({ item, shown }) => {
		const { rerender } = render(<StoryBlockMenu request={REQUEST} onClose={vi.fn()} loadSql={loadSql} />);
		expect(screen.queryByRole('menuitem', { name: 'Edit chart' })).toBeNull();

		fireEvent.click(screen.getByRole('menuitem', { name: item }));
		rerender(<StoryBlockMenu request={null} onClose={vi.fn()} loadSql={loadSql} />);

		expect(await screen.findByText(shown)).toBeDefined();
	});
});
