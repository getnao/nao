import { beforeEach, describe, expect, it, vi } from 'vitest';

import { getStoryTemplateWarnings, sqlQueriesFromResults } from '../../src/services/story-template-validation';

const mocks = vi.hoisted(() => ({
	getLatestSqlQueriesByIds: vi.fn(),
}));

vi.mock('../../src/queries/execute-sql.queries', () => ({
	getLatestSqlQueriesByIds: mocks.getLatestSqlQueriesByIds,
}));

const PREVIOUS_TURN_ID = 'query_aaaa1111';
const SAME_TURN_ID = 'query_bbbb2222';
const UNKNOWN_ID = 'query_cccc3333';

function storyCode(...queryIds: string[]): string {
	return queryIds.map((queryId) => `<chart query_id="${queryId}" chart_type="bar" x_axis_key="x" />`).join('\n');
}

function missingQueryWarning(queryId: string): string {
	return `Story references query_id "${queryId}", which was not produced by any execute_sql call in this chat.`;
}

describe('getStoryTemplateWarnings', () => {
	beforeEach(() => {
		mocks.getLatestSqlQueriesByIds.mockReset();
		mocks.getLatestSqlQueriesByIds.mockImplementation(async (_chatId: string, ids: Set<string>) =>
			ids.has(PREVIOUS_TURN_ID) ? { [PREVIOUS_TURN_ID]: { sqlQuery: 'SELECT 1', adminMode: false } } : {},
		);
	});

	it('does not flag a query id that only exists in the current turn', async () => {
		const warnings = await getStoryTemplateWarnings('chat-1', storyCode(SAME_TURN_ID), {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2' },
		});

		expect(warnings).toEqual([]);
	});

	it('still flags a query id that exists nowhere', async () => {
		const warnings = await getStoryTemplateWarnings('chat-1', storyCode(UNKNOWN_ID), {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2' },
		});

		expect(warnings).toHaveLength(1);
		expect(warnings[0]).toContain(missingQueryWarning(UNKNOWN_ID));
	});

	it('still resolves a query id persisted by a previous turn', async () => {
		const warnings = await getStoryTemplateWarnings('chat-1', storyCode(PREVIOUS_TURN_ID, SAME_TURN_ID), {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2' },
		});

		expect(warnings).toEqual([]);
		expect(mocks.getLatestSqlQueriesByIds).toHaveBeenCalledWith('chat-1', new Set([PREVIOUS_TURN_ID]), true);
	});

	it.each([
		['bar', 'right', 'needs chart_type="mixed"'],
		['mixed', 'left', 'has no series with y_axis="right"'],
		['mixed', 'right', null],
	] as const)('checks secondary axis configuration (%s, %s)', async (chartType, axis, warning) => {
		const code = `<chart query_id="${SAME_TURN_ID}" chart_type="${chartType}" x_axis_key="x" y_axis_right_label="Rate" series='[{"data_key":"rate","y_axis":"${axis}"}]' />`;
		const warnings = await getStoryTemplateWarnings('chat-1', code, {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2', columns: ['x', 'rate'] },
		});

		expect(warnings).toEqual(warning ? [expect.stringContaining(warning)] : []);
	});

	it('flags a missing series column in a grid chart using same-turn query columns', async () => {
		const code = `<grid><chart query_id="${SAME_TURN_ID}" chart_type="mixed" x_axis_key="x" series='[{"data_key":"missing_rate","y_axis":"right"}]' /></grid>`;
		const warnings = await getStoryTemplateWarnings('chat-1', code, {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2', columns: ['x', 'rate'] },
		});

		expect(warnings).toEqual([expect.stringContaining('absent from the saved query result: missing_rate')]);
	});

	it.each([
		['custom_key', []],
		['missing_key', [expect.stringContaining('absent from the saved query result: missing_key')]],
	] as const)('checks custom chart bindings without built-in axis validation (%s)', async (key, expected) => {
		const code = `<chart query_id="${SAME_TURN_ID}" chart_type="custom_chart" x_axis_key="x" series='[{"data_key":"${key}","y_axis":"right"}]' />`;
		const warnings = await getStoryTemplateWarnings('chat-1', code, {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2', columns: ['x', 'custom_key'] },
		});

		expect(warnings).toEqual(expected);
	});

	it.each([
		['pie', false],
		['donut', false],
		['scatter', false],
		['bar', true],
		['mixed', true],
		['custom_chart', true],
	] as const)('only checks breakdown bindings when supported (%s)', async (chartType, supportsBreakdown) => {
		const code = `<chart query_id="${SAME_TURN_ID}" chart_type="${chartType}" x_axis_key="x" breakdown_key="missing_region" series='[{"data_key":"rate"}]' />`;
		const warnings = await getStoryTemplateWarnings('chat-1', code, {
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2', columns: ['x', 'rate'] },
		});

		expect(warnings).toEqual(
			supportsBreakdown ? [expect.stringContaining('absent from the saved query result: missing_region')] : [],
		);
	});

	it('accepts case-insensitive chart bindings in persisted query columns', async () => {
		mocks.getLatestSqlQueriesByIds.mockResolvedValue({
			[PREVIOUS_TURN_ID]: { sqlQuery: 'SELECT 1', columns: ['X', 'RATE', 'REGION'], adminMode: false },
		});
		const code = `<chart query_id="${PREVIOUS_TURN_ID}" chart_type="mixed" x_axis_key="x" breakdown_key="region" series='[{"data_key":"rate","y_axis":"right"}]' />`;

		const warnings = await getStoryTemplateWarnings('chat-1', code);

		expect(warnings).toEqual([]);
	});

	it('checks bindings against persisted query columns', async () => {
		mocks.getLatestSqlQueriesByIds.mockResolvedValue({
			[PREVIOUS_TURN_ID]: { sqlQuery: 'SELECT 1', columns: ['x', 'rate'], adminMode: false },
		});
		const code = `<chart query_id="${PREVIOUS_TURN_ID}" chart_type="mixed" x_axis_key="x" series='[{"data_key":"missing_rate","y_axis":"right"}]' />`;

		const warnings = await getStoryTemplateWarnings('chat-1', code);

		expect(warnings).toEqual([expect.stringContaining('absent from the saved query result: missing_rate')]);
	});

	it('flags a map block that lacks the columns its map_type requires', async () => {
		const code = `<map query_id="${SAME_TURN_ID}" map_type="scatter_bubble" title="Stores" />`;

		const warnings = await getStoryTemplateWarnings('chat-1', code, { [SAME_TURN_ID]: { sqlQuery: 'SELECT 2' } });

		expect(warnings).toEqual([
			`<map query_id="${SAME_TURN_ID}" map_type="scatter_bubble"> is missing latitude_key, longitude_key, size_key. Add the columns display_map requires for this map_type to the tag; until then the map may not render.`,
		]);
	});

	it('checks a map block with its parameters replaced by their defaults', async () => {
		const code = [
			`<parameter id="kind" options='["choropleth","points"]' default="choropleth" />`,
			`<map query_id="${SAME_TURN_ID}" map_type="{{ params.kind }}" value_key="sales" region_key="country" region_boundaries="world_countries" title="Sales" />`,
		].join('\n');

		const warnings = await getStoryTemplateWarnings('chat-1', code, { [SAME_TURN_ID]: { sqlQuery: 'SELECT 2' } });

		expect(warnings).not.toContainEqual(expect.stringContaining('<map'));
	});

	it('does not flag a complete map block', async () => {
		const code = `<map query_id="${SAME_TURN_ID}" map_type="points" latitude_key="lat" longitude_key="lng" title="Stores" />`;

		const warnings = await getStoryTemplateWarnings('chat-1', code, { [SAME_TURN_ID]: { sqlQuery: 'SELECT 2' } });

		expect(warnings).toEqual([]);
	});

	it('skips the database lookup when every referenced id comes from the current turn', async () => {
		await getStoryTemplateWarnings('chat-1', storyCode(SAME_TURN_ID), { [SAME_TURN_ID]: { sqlQuery: 'SELECT 2' } });

		expect(mocks.getLatestSqlQueriesByIds).not.toHaveBeenCalled();
	});

	it('uses same-turn SQL for filter checks so same-turn filter usage is not reported as unused', async () => {
		const code = [
			'<filter id="country" label="Country" type="select" options=\'["fr"]\' />',
			storyCode(SAME_TURN_ID),
		].join('\n');
		const sqlQuery =
			'SELECT 1 FROM t WHERE 1 = 1 {% filter country %} AND country IN ({{ filters.country.sql }}) {% endfilter %}';

		const warnings = await getStoryTemplateWarnings('chat-1', code, { [SAME_TURN_ID]: { sqlQuery } });

		expect(warnings).toEqual([]);
	});
});

describe('sqlQueriesFromResults', () => {
	it('keeps only results that carry their SQL', () => {
		const results = new Map([
			[SAME_TURN_ID, { columns: ['rate'], data: [], sqlQuery: 'SELECT 2', databaseId: 'db-1' }],
			[PREVIOUS_TURN_ID, { columns: [], data: [] }],
		]);

		expect(sqlQueriesFromResults(results)).toEqual({
			[SAME_TURN_ID]: { sqlQuery: 'SELECT 2', databaseId: 'db-1', columns: ['rate'] },
		});
	});
});
