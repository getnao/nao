import { DEFAULT_COLORS, LINE_MAX_WIDTH, LINE_MIN_WIDTH } from '@nao/shared';
import { DEFAULT_DARK_STORY_THEME, DEFAULT_STORY_THEME, type StoryThemePair } from '@nao/shared/story-theme';
import { afterAll, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/utils/safe-fetch', () => ({
	safeFetch: vi.fn(async () => {
		throw new Error('no network in tests');
	}),
	parseAndValidateGeoJson: vi.fn(),
}));

import { closeBrowser, getBrowser } from '../../src/utils/headless-browser';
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

	it('names the missing line columns of a lines map', async () => {
		const html = await generateStoryHtml(
			{ title: 'Story', code: '<map query_id="q1" map_type="lines" origin_latitude_key="a" title="Flows" />' },
			null,
		);

		expect(html).toContain(
			'missing origin_longitude_key, destination_latitude_key, destination_longitude_key (query: q1)',
		);
	});

	it('loads no map library when every map is a placeholder', async () => {
		const html = await generateStoryHtml(
			{ title: 'Story', code: '<map query_id="q1" map_type="points" title="Stores" />' },
			null,
		);

		expect(html).not.toContain(MAPLIBRE_CSS_URL);
	});
});

describe('generateStoryHtml empty blocks', () => {
	it.each([
		{ block: CHART_ONE, title: 'Revenue' },
		{ block: '<table query_id="q1" title="Details" />', title: 'Details' },
		{
			block: '<map query_id="q1" map_type="points" latitude_key="lat" longitude_key="lng" title="Stores" />',
			title: 'Stores',
		},
	])('tells a query without rows apart from a missing one in $title', async ({ block, title }) => {
		const missing = await generateStoryHtml({ title: 'Story', code: block }, null);
		const empty = await generateStoryHtml({ title: 'Story', code: block }, { q1: { columns: ['x'], data: [] } });

		expect(missing).toContain(title);
		expect(missing).toContain('Data unavailable');
		expect(missing).not.toContain('No data to display');
		expect(empty).toContain('No data to display');
		expect(empty).not.toContain('Data unavailable');
	});
});

describe('generateStoryHtml lines maps', () => {
	const LINES_BLOCK =
		'<map query_id="q1" map_type="lines" origin_latitude_key="from_lat" origin_longitude_key="from_lng" destination_latitude_key="to_lat" destination_longitude_key="to_lng" width_key="trips" label_key="route" title="Flows" />';
	const flowData = {
		q1: {
			columns: ['route', 'from_lat', 'from_lng', 'to_lat', 'to_lng', 'trips'],
			data: [
				{ route: 'Lyon → Grenoble', from_lat: 45.76, from_lng: 4.84, to_lat: 45.19, to_lng: 5.72, trips: 8 },
				{ route: 'Lyon → Annecy', from_lat: 45.76, from_lng: 4.84, to_lat: 45.9, to_lng: 6.13, trips: 4 },
			],
		},
	};

	it('hands the MapLibre script the lines, lightest first, with their widths, endpoints, legend title, and popups', async () => {
		const html = await generateStoryHtml({ title: 'Story', code: LINES_BLOCK }, flowData);

		const payload = JSON.parse(decodeAttribute(html.match(/data-map="([^"]*)"/)![1]));
		expect(payload.type).toBe('lines');
		expect(payload.legendTitle).toBe('Trips');
		expect(payload.legend.map((item: { label: string }) => item.label)).toEqual(['4', '5', '8']);
		expect(payload.endpoints).toHaveLength(3);
		expect(payload.lines.map((line: { width: number; label: string }) => [line.label, line.width])).toEqual([
			['Lyon → Annecy', LINE_MIN_WIDTH],
			['Lyon → Grenoble', LINE_MAX_WIDTH],
		]);
	});

	it('draws cased lines and deduplicated endpoint markers in the static SVG', async () => {
		const html = await generateStoryHtml({ title: 'Story', code: LINES_BLOCK }, flowData, null, [], {
			staticMaps: true,
		});

		const casingWidths = [
			...html.matchAll(/<path d="[^"]+" fill="none" stroke="#ffffff" stroke-width="([\d.]+)"/g),
		];
		const strokeWidths = [
			...html.matchAll(/<path d="[^"]+" fill="none" stroke="(?!#ffffff)[^"]+" stroke-width="([\d.]+)"/g),
		];
		const endpoints = [...html.matchAll(/<circle cx="[\d.]+" cy="[\d.]+" r="[\d.]+" fill="#ffffff"/g)];
		expect(casingWidths).toHaveLength(2);
		expect(strokeWidths.map((match) => Number(match[1]))).toEqual([LINE_MIN_WIDTH, LINE_MAX_WIDTH]);
		expect(endpoints).toHaveLength(3);
		expect(html).toContain('data-leaflet=');
	});

	it.each([
		{ variant: 'straight lines', attributes: '', arrowCount: 0 },
		{ variant: 'curved lines', attributes: ' curved="true"', arrowCount: 2 },
		{ variant: 'straight lines with arrows', attributes: ' arrows="true"', arrowCount: 2 },
	])(
		'draws an arrow on each line of $variant in both the MapLibre payload and the static SVG',
		async ({ attributes, arrowCount }) => {
			const code = LINES_BLOCK.replace(' title="Flows"', `${attributes} title="Flows"`);

			const live = await generateStoryHtml({ title: 'Story', code }, flowData);
			const payload = JSON.parse(decodeAttribute(live.match(/data-map="([^"]*)"/)![1]));
			const staticHtml = await generateStoryHtml({ title: 'Story', code }, flowData, null, [], {
				staticMaps: true,
			});

			expect(payload.lines.flatMap((line: { arrows: unknown[] }) => line.arrows)).toHaveLength(arrowCount);
			expect(staticHtml.match(/<path d="M[^"]+ Z" fill="(?!none)[^"]+"/g) ?? []).toHaveLength(arrowCount);
		},
	);
});

describe('generateStoryHtml lines spanning more than half the globe', () => {
	it('keeps every line and arrow of a London hub inside the static SVG', async () => {
		const code =
			'<map query_id="q1" map_type="lines" origin_latitude_key="from_lat" origin_longitude_key="from_lng" destination_latitude_key="to_lat" destination_longitude_key="to_lng" arrows="true" title="Hub" />';
		const london = { from_lat: 51.51, from_lng: -0.13 };
		const data = {
			q1: {
				columns: ['from_lat', 'from_lng', 'to_lat', 'to_lng'],
				data: [
					{ ...london, to_lat: 35.68, to_lng: 139.69 },
					{ ...london, to_lat: -33.87, to_lng: 151.21 },
					{ ...london, to_lat: 34.05, to_lng: -118.24 },
				],
			},
		};

		const html = await generateStoryHtml({ title: 'Story', code }, data, null, [], { staticMaps: true });

		const [, width] = html.match(/viewBox="0 0 ([\d.]+) [\d.]+"/)!.map(Number);
		const shapes = [...html.matchAll(/<path d="(M[^"]+)" fill="(?:none|[^"]+)"/g)].map((match) => match[1]);
		const xs = shapes.flatMap((d) => [...d.matchAll(/[ML]([-\d.]+),/g)].map((match) => Number(match[1])));
		expect(shapes).toHaveLength(12);
		expect(Math.min(...xs)).toBeGreaterThanOrEqual(0);
		expect(Math.max(...xs)).toBeLessThanOrEqual(width);
	});
});

function decodeAttribute(value: string): string {
	return value
		.replace(/&quot;/g, '"')
		.replace(/&#x27;/g, "'")
		.replace(/&lt;/g, '<')
		.replace(/&gt;/g, '>')
		.replace(/&amp;/g, '&');
}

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

	it('frames tables with the block border and draws the header rule with the table border', async () => {
		const theme: StoryThemePair = {
			...THEME,
			light: {
				...THEME.light,
				block: { ...THEME.light.block, borderColor: '#0e7490', borderWidth: 2 },
				table: { ...THEME.light.table, borderColor: '#c4b5fd', borderWidth: 0 },
			},
		};
		const html = await generateStoryHtml(THEMED_STORY, QUERY_DATA, null, undefined, { theme });

		expect(html).toContain('border:2px solid #0e7490');
		expect(html).toContain('border-bottom:0px solid #c4b5fd');
	});

	it('inlines the theme into emailed stories, where stylesheets are stripped', async () => {
		const { html } = await generateStoryEmailHtml(THEMED_STORY, QUERY_DATA, null, undefined, THEME);

		expect(html).toContain('color:#0b1f3a');
		expect(html).toContain('background:#e8dcc4');
	});
});

describe('generateStoryHtml markdown images', () => {
	const PNG_DATA_URI = 'data:image/png;base64,iVBORw0KGgo=';
	const IMAGE_STORY = {
		title: 'Story',
		code: '![Revenue](gs://bucket/revenue.png)\n\n![Hidden](gs://bucket/hidden.png)\n\n![Logo](https://example.com/logo.png)\n\n![Revenue again](gs://bucket/revenue.png)',
		images: { 'gs://bucket/revenue.png': PNG_DATA_URI },
	};

	it('embeds the images nao read and leaves out the ones it could not read', async () => {
		const html = await generateStoryHtml(IMAGE_STORY, null);

		expect(html).toContain(`src="${PNG_DATA_URI}"`);
		expect(html).not.toContain('gs://bucket');
		expect(html).not.toContain('example.com/logo.png');
	});

	it('attaches each image nao read once to an emailed story, however often it shows', async () => {
		const { html, images } = await generateStoryEmailHtml(IMAGE_STORY, null);

		expect(html.match(/src="cid:story-img-0"/g)).toHaveLength(2);
		expect(images).toEqual([expect.objectContaining({ cid: 'story-img-0', contentType: 'image/png' })]);
		expect(html).not.toContain('gs://bucket');
	});
});

describe('generateStoryHtml table formatting', () => {
	it('colors the cells a table formatting rule matches', async () => {
		const code = `<table query_id="q2" formatting='{"orders":{"type":"threshold","operator":">=","value":3,"color":"#123456"}}' />`;

		const html = await generateStoryHtml({ title: 'Story', code }, QUERY_DATA);

		expect(html).toContain('background:#123456');
	});

	it('renders saved display labels without changing the data keys', async () => {
		const code = `<table query_id="q2" columns="month, orders" column_labels='{"orders":"Order count"}' />`;

		const html = await generateStoryHtml({ title: 'Story', code }, QUERY_DATA);

		expect(html).toContain('Order count');
		expect(html).toContain('Jan');
		expect(html).toContain('>3<');
		expect(html).not.toContain('>Orders<');
	});
});

describe('generateStoryHtml chart height', () => {
	it('uses the height from the chart block', async () => {
		const html = await generateStoryHtml(
			{
				title: 'Story',
				code: `<chart query_id="q2" chart_type="bar" x_axis_key="month" series='[{"data_key":"orders"}]' title="Orders" show_legend="false" height="700" />`,
			},
			QUERY_DATA,
		);

		expect(html).toContain('viewBox="0 0 852 700"');
	});

	it('expands dense horizontal bar charts automatically without growing small ones', async () => {
		const denseRows = Array.from({ length: 60 }, (_, index) => ({
			customer: `Customer ${index + 1}`,
			orders: index + 1,
		}));
		const smallRows = denseRows.slice(0, 6);
		const code = `<chart query_id="q2" chart_type="horizontal_bar" x_axis_key="customer" series='[{"data_key":"orders"}]' title="Orders" show_legend="false" />`;

		const denseHtml = await generateStoryHtml(
			{ title: 'Story', code },
			{ q2: { data: denseRows, columns: ['customer', 'orders'] } },
		);
		const smallHtml = await generateStoryHtml(
			{ title: 'Story', code },
			{ q2: { data: smallRows, columns: ['customer', 'orders'] } },
		);

		expect(denseHtml).toContain('viewBox="0 0 852 1160"');
		expect(smallHtml).toContain('viewBox="0 0 852 479"');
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

	it('hides the legend of emailed charts when show_legend is false', async () => {
		const shown = await generateStoryEmailHtml(chartStory('bar'), QUERY_DATA);
		const hidden = await generateStoryEmailHtml(chartStory('bar', ' show_legend="false"'), QUERY_DATA);

		expect(shown.html).toContain(LEGEND_MARKER);
		expect(hidden.html).not.toContain(LEGEND_MARKER);
	});
});

const isChromeAvailable = await getBrowser().then(
	() => true,
	() => false,
);

describe.skipIf(!isChromeAvailable)('generateStoryHtml chart legend layout', () => {
	const PDF_PRINTABLE_WIDTH_PX = 714;

	afterAll(async () => {
		await closeBrowser();
	});

	it('keeps every legend entry inside the printed page', async () => {
		const series = [
			...Array.from({ length: 8 }, (_, index) => ({
				data_key: `series_${index}`,
				label: `Customers who purchased during reporting period ${index}`,
			})),
			{ data_key: 'oversized', label: 'unbroken_'.repeat(30) },
		];
		const row = Object.fromEntries([['bucket', '0-9'], ...series.map((item, index) => [item.data_key, index])]);
		const html = await generateStoryHtml(
			{
				title: 'Story',
				code: `<chart query_id="q3" chart_type="bar" x_axis_key="bucket" series='${JSON.stringify(series)}' />`,
			},
			{ q3: { columns: Object.keys(row), data: [row] } },
		);

		const entries = await measureLegendEntries(html, PDF_PRINTABLE_WIDTH_PX);

		expect(entries).toHaveLength(series.length);
		for (const entry of entries) {
			expect(entry.left).toBeGreaterThanOrEqual(0);
			expect(entry.right).toBeLessThanOrEqual(PDF_PRINTABLE_WIDTH_PX);
			expect(entry.swatchLeft).toBeGreaterThanOrEqual(0);
		}
	});
});

async function measureLegendEntries(html: string, width: number) {
	const page = await (await getBrowser()).newPage();
	try {
		await page.emulateMediaType('print');
		await page.setViewport({ width, height: 1000 });
		await page.setContent(html, { waitUntil: 'domcontentloaded' });
		return await page.$$eval('div[style*="width:8px;height:8px"]', (swatches) =>
			swatches.map((swatch) => {
				const entry = swatch.parentElement!.getBoundingClientRect();
				return { left: entry.left, right: entry.right, swatchLeft: swatch.getBoundingClientRect().left };
			}),
		);
	} finally {
		await page.close();
	}
}
