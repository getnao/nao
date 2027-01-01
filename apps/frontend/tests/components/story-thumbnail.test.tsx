// @vitest-environment jsdom

import { cleanup, render } from '@testing-library/react';
import { afterEach, describe, expect, it } from 'vitest';
import type { StorySummary } from '@nao/shared/types';

import { StoryThumbnail } from '@/components/story-thumbnail';

describe('StoryThumbnail', () => {
	afterEach(cleanup);

	it.each([
		'bar',
		'stacked_bar',
		'stacked_bar_100',
		'horizontal_bar',
		'horizontal_bar_100',
		'line',
		'area',
		'stacked_area',
		'stacked_area_100',
		'mixed',
		'pie',
		'donut',
		'scatter',
		'radar',
	])('renders a static SVG preview without injected style tags for %s charts', (chartType) => {
		const summary: StorySummary = {
			segments: [
				{ type: 'text', content: '# Quarterly metrics' },
				{ type: 'chart', chartType, title: 'Revenue' },
			],
		};

		const { container } = render(<StoryThumbnail summary={summary} />);

		expect(container.querySelectorAll('svg').length).toBeGreaterThanOrEqual(1);
		expect(container.querySelectorAll('style')).toHaveLength(0);
	});
});
