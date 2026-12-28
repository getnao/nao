import { STORY_OFFLINE_QUERY_MESSAGE } from '@nao/shared/story-app';
import { describe, expect, it, vi } from 'vitest';

import { checkClassicStoryData, checkCustomStoryRender } from '../../src/services/story-errors';
import { renderStoryScreenshot } from '../../src/utils/story-screenshot';

const STORY = { id: 'story-1', chatId: 'chat-1', slug: 'story', isLive: false, cacheSchedule: null };

vi.mock('../../src/services/custom-story', () => ({
	getLatestCustomStoryVersionByStoryId: async () => ({ theme: null }),
}));
vi.mock('../../src/services/custom-story-export', () => ({
	buildCustomStoryDocumentByStoryId: async () => '<html></html>',
}));
vi.mock('../../src/services/live-story', () => ({
	getStoryReaderQueryData: async () => ({
		queryData: {
			q1: { columns: ['MONTH', 'REVENUE', 'RATE', 'LAT', 'LON'], data: [] },
		},
	}),
}));
vi.mock('../../src/utils/story-screenshot', () => ({
	renderStoryScreenshot: vi.fn(async () => ({
		ready: true,
		blank: false,
		runtimeErrors: [STORY_OFFLINE_QUERY_MESSAGE, "Cannot read properties of undefined (reading 'toFixed')"],
		blockErrors: [
			`${STORY_OFFLINE_QUERY_MESSAGE} Retry`,
			'Query q1 is not part of this export. Retry',
			`password="${'secret words '.repeat(20)}" ${'x'.repeat(300)}`,
		],
		deck: [],
		image: Buffer.alloc(0),
	})),
}));

describe('checkCustomStoryRender', () => {
	it('reports story errors but not the requests an offline render cannot run, and shortens them once redacted', async () => {
		await expect(checkCustomStoryRender('story-1', {})).resolves.toEqual([
			"Runtime error: Cannot read properties of undefined (reading 'toFixed')",
			'Data block error: Query q1 is not part of this export. Retry',
			`Data block error: ${`password="***" ${'x'.repeat(300)}`.slice(0, 200)}`,
		]);
	});

	it('reports deck slides that are not one Slide or whose content does not fit', async () => {
		const fits = { title: 'Cover', cutOffPx: 0, cutOffText: '' };
		vi.mocked(renderStoryScreenshot).mockResolvedValueOnce({
			ready: true,
			blank: false,
			runtimeErrors: [],
			blockErrors: [],
			deck: [
				{ frames: [fits] },
				{ frames: [] },
				{ frames: [fits, fits] },
				{ frames: [{ title: 'Growth', cutOffPx: 240, cutOffText: 'Top days' }] },
			],
			image: Buffer.alloc(0),
		});

		await expect(checkCustomStoryRender('story-1', {})).resolves.toEqual([
			expect.stringMatching(/^Slide 2 of the deck is not a <Slide>/),
			expect.stringMatching(/^Slide 3 of the deck holds 2 <Slide> elements/),
			expect.stringMatching(
				/^Slide 4 of the deck \("Growth"\) has content that does not fit such as "Top days": it reaches 240px/,
			),
		]);
		expect(renderStoryScreenshot).toHaveBeenLastCalledWith(
			expect.any(String),
			expect.any(Object),
			expect.any(Array),
			{ inspectDeck: true },
		);
	});
});

describe('checkClassicStoryData', () => {
	it.each([
		['matches columns case-insensitively', 'bar', '{"data_key":"revenue"}', '', []],
		[
			'reports a column the query does not return',
			'bar',
			'{"data_key":"margin"}',
			'',
			[
				'Chart "Sales" uses "margin", which query "q1" does not return. Its columns: MONTH, REVENUE, RATE, LAT, LON.',
			],
		],
		[
			'reports a right-axis series outside a mixed chart',
			'bar',
			'{"data_key":"rate","y_axis":"right"}',
			'',
			[expect.stringContaining('only chart_type="mixed" draws')],
		],
		[
			'reports right-axis settings without a right series',
			'mixed',
			'{"data_key":"rate"}',
			'y_axis_right_label="Rate"',
			[expect.stringContaining('no series uses it')],
		],
		['accepts a mixed chart with a right series', 'mixed', '{"data_key":"rate","y_axis":"right"}', '', []],
		[
			'ignores the breakdown a pie chart does not draw',
			'pie',
			'{"data_key":"revenue"}',
			'breakdown_key="region"',
			[],
		],
		[
			'reports a breakdown column the query does not return',
			'bar',
			'{"data_key":"revenue"}',
			'breakdown_key="region"',
			[expect.stringContaining('uses "region"')],
		],
	])('%s', async (_case, chartType, series, extra, expected) => {
		const code = `<chart query_id="q1" chart_type="${chartType}" title="Sales" x_axis_key="month" ${extra} series='[${series}]' />`;

		await expect(checkClassicStoryData(STORY, code)).resolves.toEqual(expected);
	});

	it.each([
		[
			'checks the endpoints of a line map',
			'map_type="lines" origin_latitude_key="lat" origin_longitude_key="lon" destination_latitude_key="dest_lat" destination_longitude_key="lon"',
			[expect.stringContaining('Map "Routes" uses "dest_lat"')],
		],
		[
			'ignores the columns a map type does not draw',
			'map_type="points" latitude_key="lat" longitude_key="lon" destination_latitude_key="dest_lat" region_key="state"',
			[],
		],
	])('%s', async (_case, attributes, expected) => {
		const code = `<map query_id="q1" title="Routes" ${attributes} />`;

		await expect(checkClassicStoryData(STORY, code)).resolves.toEqual(expected);
	});
});
