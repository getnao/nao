import { DEFAULT_COLORS } from '@nao/shared';
import { DEFAULT_DARK_STORY_THEME, DEFAULT_STORY_THEME, type StoryThemePair } from '@nao/shared/story-theme';
import { describe, expect, it } from 'vitest';

import { generateStoryEmailHtml, generateStoryHtml, MAPLIBRE_CSS_URL } from '../../src/utils/story-html';

const CHART_ONE =
	'<chart query_id="q1" chart_type="line" x_axis_key="month" series=\'[{"data_key":"revenue"}]\' title="Revenue" />';
const CHART_TWO =
	'<chart query_id="q2" chart_type="bar" x_axis_key="month" series=\'[{"data_key":"orders"}]\' title="Orders" />';

describe('generateStoryHtml incomplete maps', () => {
	it('renders a placeholder naming the missing coordinate columns', async () => {
		const html = await generateStoryHtml(
			{ title: 'Story', code: '<map query_id="q1" map_type="scatter_bubble" title="Stores" />' },
			null,
		);

		expect(html).toContain('Stores');
		expect(html).toContain('missing latitude_key, longitude_key (query: q1)');
		expect(html).not.toContain('Data unavailable');
	});

	it('loads no map library when every map is a placeholder', async () => {
		const html = await generateStoryHtml(
			{ title: 'Story', code: '<map query_id="q1" map_type="points" title="Stores" />' },
			null,
		);

		expect(html).not.toContain(MAPLIBRE_CSS_URL);
	});
});

describe('generateStoryHtml grid flattening', () => {
	it.each([
		{ variant: 'with widths', attributes: 'widths="3,1"' },
		{ variant: 'without widths', attributes: 'cols="2"' },
	])('flattens grids $variant', async ({ attributes }) => {
		const html = await generateStoryHtml(
			{ title: 'Story', code: `<grid ${attributes}>${CHART_ONE}${CHART_TWO}</grid>` },
			null,
		);

		expect(html).not.toContain('grid-template-columns');
		expect(html).toContain('Revenue');
		expect(html).toContain('Orders');
	});
});

const THEME: StoryThemePair = {
	light: {
		...DEFAULT_STORY_THEME,
		surfaces: { page: '#fbf7ef', sunken: '#f1e9da' },
		text: { ...DEFAULT_STORY_THEME.text, headingColor: '#0b1f3a', bodyColor: '#2d3a4f', bodyFont: 'Lora, serif' },
		table: { ...DEFAULT_STORY_THEME.table, headerBackground: '#e8dcc4' },
		charts: { ...DEFAULT_STORY_THEME.charts, series: ['#c2410c', '#0f766e', '#7c3aed'] },
	},
	dark: DEFAULT_DARK_STORY_THEME,
};

const THEMED_STORY = {
	title: 'Story',
	code: `# Revenue\n\n${CHART_TWO}\n\n<table query_id="q2" title="Orders" />`,
};
const QUERY_DATA = { q2: { columns: ['month', 'orders'], data: [{ month: 'Jan', orders: 3 }] } };

describe('generateStoryHtml theme', () => {
	it('keeps the default look when the story has no theme', async () => {
		const html = await generateStoryHtml(THEMED_STORY, QUERY_DATA);

		expect(html).toContain('color:#111827');
		expect(html).toContain(`fill="${DEFAULT_COLORS[0]}"`);
		expect(html).not.toContain('#fbf7ef');
	});

	it('paints the document, tables and chart series with the light theme', async () => {
		const html = await generateStoryHtml(THEMED_STORY, QUERY_DATA, null, undefined, { theme: THEME });

		expect(html).toContain('background:#fbf7ef');
		expect(html).toContain('@page{background:#fbf7ef}');
		expect(html).toContain('color:#0b1f3a');
		expect(html).toContain('font-family:Lora, serif');
		expect(html).toContain('background:#e8dcc4');
		expect(html).toContain('fill="#c2410c"');
		expect(html).toContain('--background:#fbf7ef');
		expect(html).not.toContain(DEFAULT_DARK_STORY_THEME.surfaces.page);
	});

	it('inlines the theme into emailed stories, where stylesheets are stripped', async () => {
		const { html } = await generateStoryEmailHtml(THEMED_STORY, QUERY_DATA, null, undefined, THEME);

		expect(html).toContain('color:#0b1f3a');
		expect(html).toContain('background:#e8dcc4');
	});
});

describe('generateStoryHtml table formatting', () => {
	it('colors the cells a table formatting rule matches', async () => {
		const code = `<table query_id="q2" formatting='{"orders":{"type":"threshold","operator":">=","value":3,"color":"#123456"}}' />`;

		const html = await generateStoryHtml({ title: 'Story', code }, QUERY_DATA);

		expect(html).toContain('background:#123456');
	});
});

describe('generateStoryHtml tabs', () => {
	it('renders each tab as a titled section with its content', async () => {
		const html = await generateStoryHtml(
			{
				title: 'Tabbed story',
				code: `<tab title="Overview">
## Summary
Hello overview
</tab>
<tab title="Details">
Some details text
</tab>`,
			},
			null,
		);

		expect(html).toContain('Overview');
		expect(html).toContain('Details');
		expect(html).toContain('Hello overview');
		expect(html).toContain('Some details text');
	});

	it('formats KPI values with the series value format', async () => {
		const html = await generateStoryHtml(
			{
				title: 'Revenue story',
				code: `<chart query_id="q1" chart_type="kpi_card" x_axis_key="month" series='[{"data_key":"revenue","color":"#2563eb","value_format":{"d3_format":",.2f","prefix":"$","suffix":" USD"}}]' />`,
			},
			{ q1: { data: [{ month: 'July', revenue: 1234.5 }], columns: ['month', 'revenue'] } },
		);

		expect(html).toContain('$1,234.50 USD');
	});
});

const LEGEND_MARKER = 'flex-wrap:wrap;align-items:center;justify-content:center;gap:6px 16px';

describe('generateStoryHtml chart legend visibility', () => {
	const chartStory = (chartType: string, attr = '') => ({
		title: 'Story',
		code: `<chart query_id="q2" chart_type="${chartType}" x_axis_key="month" series='[{"data_key":"orders"}]' title="Orders"${attr} />`,
	});

	it('shows the legend of a single-series bar chart by default', async () => {
		expect(await generateStoryHtml(chartStory('bar'), QUERY_DATA)).toContain(LEGEND_MARKER);
	});

	it('hides the legend when show_legend is false', async () => {
		const html = await generateStoryHtml(chartStory('bar', ' show_legend="false"'), QUERY_DATA);

		expect(html).not.toContain(LEGEND_MARKER);
	});

	it('shows the legend of a single-series horizontal bar chart when show_legend is true', async () => {
		expect(await generateStoryHtml(chartStory('horizontal_bar'), QUERY_DATA)).not.toContain(LEGEND_MARKER);
		expect(await generateStoryHtml(chartStory('horizontal_bar', ' show_legend="true"'), QUERY_DATA)).toContain(
			LEGEND_MARKER,
		);
	});

	it('wraps a legend wider than the page so every series keeps its entry', async () => {
		const labels = ['Customers who purchased this period', 'Customers who purchased the previous period'];
		const series = JSON.stringify([
			{ data_key: 'current', label: labels[0] },
			{ data_key: 'previous', label: labels[1] },
		]);
		const html = await generateStoryHtml(
			{ title: 'Story', code: `<chart query_id="q3" chart_type="bar" x_axis_key="bucket" series='${series}' />` },
			{ q3: { columns: ['bucket', 'current', 'previous'], data: [{ bucket: '0-9', current: 3, previous: 2 }] } },
		);

		expect(html).toContain(LEGEND_MARKER);
		for (const label of labels) {
			expect(html).toContain(`<span style="overflow-wrap:anywhere">${label}</span>`);
		}
	});

	it('hides the legend of emailed charts when show_legend is false', async () => {
		const shown = await generateStoryEmailHtml(chartStory('bar'), QUERY_DATA);
		const hidden = await generateStoryEmailHtml(chartStory('bar', ' show_legend="false"'), QUERY_DATA);

		expect(shown.html).toContain(LEGEND_MARKER);
		expect(hidden.html).not.toContain(LEGEND_MARKER);
	});
});
