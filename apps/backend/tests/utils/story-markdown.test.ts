import '../../src/env';

import sharp from 'sharp';
import { describe, expect, it, vi } from 'vitest';

import { getChartById } from '../../src/queries/chart-image';
import { generateStoryMarkdown } from '../../src/utils/story-markdown';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const CHART =
	'<chart query_id="q1" chart_type="bar" x_axis_key="month" series=\'[{"data_key":"revenue"}]\' title="Revenue [EUR]" />';
const QUERY_DATA = {
	q1: {
		columns: ['month', 'revenue'],
		data: [
			{ month: 'Jan', revenue: 10 },
			{ month: 'Feb', revenue: 20 },
		],
	},
};
const IMAGE_ID = '2f1c9b3e-0000-4000-8000-000000000000';
const IMAGE_PATTERN = /!\[Revenue \\\[EUR\\\]\]\((https?:\/\/[^)]+\/c\/story\/[\w-]+\.png)\)/;

describe('generateStoryMarkdown', () => {
	it('renders tabs as headings and query results as escaped Markdown tables', async () => {
		const markdown = await generateStoryMarkdown(
			{
				title: 'Quarterly report',
				code: '<tab title="Overview">\nIntro\n\n<table query_id="q2" title="Results" />\n</tab>',
			},
			{ q2: { columns: ['name', 'notes'], data: [{ name: 'A | B', notes: '*first*\nsecond' }] } },
		);

		expect(markdown).toBe(
			[
				'# Quarterly report',
				'## Overview',
				'Intro',
				'**Results**',
				'| Name | Notes |\n| --- | --- |\n| A \\| B | \\*first\\* second |',
			].join('\n\n'),
		);
	});

	it('uses saved labels without reading inherited labels for other columns', async () => {
		const code = `<table query_id="q2" column_labels='{"name":"Customer name","constructor":"Factory"}' />`;
		const markdown = await generateStoryMarkdown(
			{ title: '', code },
			{
				q2: {
					columns: ['name', 'toString', 'constructor'],
					data: [{ name: 'Acme', toString: 'Text', constructor: 'Build' }],
				},
			},
		);

		expect(markdown).toBe('| Customer name | ToString | Factory |\n| --- | --- | --- |\n| Acme | Text | Build |');
	});

	it.each([
		{ block: '<table query_id="missing" title="Details" />', expected: '**Details**\n\n_Table data unavailable._' },
		{ block: CHART.replace('q1', 'missing'), expected: '**Revenue [EUR]**\n\n_Chart unavailable._' },
	])('marks $expected when its data is missing', async ({ block, expected }) => {
		const markdown = await generateStoryMarkdown({ title: '', code: block }, QUERY_DATA);

		expect(markdown).toBe(expected);
	});

	it('links charts to a stored image that a second export reuses', async () => {
		const story = { title: 'Report', code: `<grid cols="2">${CHART}</grid>` };

		const first = (await generateStoryMarkdown(story, QUERY_DATA)).match(IMAGE_PATTERN);
		const second = (await generateStoryMarkdown(story, QUERY_DATA)).match(IMAGE_PATTERN);

		expect(first?.[1]).toBeDefined();
		expect(second?.[1]).toBe(first?.[1]);
	});

	it('renders charts with their story parameters resolved', async () => {
		const parameter = `<parameter id="metric" type="metric" options='[{"value":"revenue"}]' default="revenue" />`;
		const parameterizedChart = CHART.replace('"data_key":"revenue"', '"data_key":"{{ params.metric }}"');

		const plain = (await generateStoryMarkdown({ title: '', code: CHART }, QUERY_DATA)).match(IMAGE_PATTERN);
		const parameterized = (
			await generateStoryMarkdown({ title: '', code: `${parameter}\n${parameterizedChart}` }, QUERY_DATA)
		).match(IMAGE_PATTERN);

		expect(parameterized?.[1]).toBe(plain?.[1]);
	});

	it('publishes the images nao read as PNGs, inline or by reference, and keeps the others and code samples as written', async () => {
		const jpeg = await sharp({ create: { width: 1, height: 1, channels: 3, background: '#fff' } })
			.jpeg()
			.toBuffer();
		const story = {
			title: '',
			code: [
				`![Photo](attachment://${IMAGE_ID})`,
				'![Logo][logo]',
				'[logo]: <gs://bucket/logo.png>',
				'![Gone](gs://bucket/gone.png)',
				'Write `![Logo](gs://bucket/logo.png)` to show the logo:',
				'```md\n![Logo](gs://bucket/logo.png)\n```',
			].join('\n\n'),
			images: {
				[`attachment://${IMAGE_ID}`]: `data:image/jpeg;base64,${jpeg.toString('base64')}`,
				'gs://bucket/logo.png': `data:image/jpeg;base64,${jpeg.toString('base64')}`,
			},
		};

		const markdown = await generateStoryMarkdown(story, null);
		const photoUrl = markdown.match(/!\[Photo\]\((\S+\/c\/story\/([\w-]+)\.png)\)/);

		expect(markdown).toContain(`[logo]: <${photoUrl?.[1]}>`);
		expect(markdown).toContain('![Gone](gs://bucket/gone.png)');
		expect(markdown).toContain('Write `![Logo](gs://bucket/logo.png)` to show the logo:');
		expect(markdown).toContain('```md\n![Logo](gs://bucket/logo.png)\n```');
		expect(markdown).not.toContain('attachment://');
		const stored = Buffer.from(await getChartById(photoUrl![2]), 'base64');
		expect((await sharp(stored).metadata()).format).toBe('png');
	});

	it('writes KPI cards as text', async () => {
		const kpi = `<chart query_id="q1" chart_type="kpi_card" x_axis_key="month" series='[{"data_key":"revenue","label":"Revenue"}]' comparison_mode="percentage" title="Sales" />`;

		const markdown = await generateStoryMarkdown({ title: '', code: kpi }, QUERY_DATA);

		expect(markdown).toBe('**Sales**\n\n- **Revenue**: 20 (+100% vs. previous period)');
	});
});
