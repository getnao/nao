// @vitest-environment jsdom

import { cleanup, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import type * as StoryHost from '@/story-runtime/story-host';
import { BarChart } from '@/story-runtime/story-kit/bar-chart';

const host = vi.hoisted(() => ({ print: false }));
vi.mock('@/story-runtime/story-host', async (importOriginal) => ({
	...(await importOriginal<typeof StoryHost>()),
	isPrintMode: () => host.print,
}));

afterEach(() => {
	cleanup();
	host.print = false;
	vi.unstubAllGlobals();
});

describe('ChartBlock dense horizontal bars', () => {
	const data = Array.from({ length: 60 }, (_, index) => ({ customer: `Customer ${index + 1}`, revenue: index + 1 }));

	it.each([
		{ print: false, scrolls: true },
		{ print: true, scrolls: false },
	])('scrolls on screen but prints every row (print=$print)', ({ print, scrolls }) => {
		host.print = print;
		stubResizeObserver();
		vi.spyOn(console, 'warn').mockImplementation(() => {});

		const { container } = render(<BarChart horizontal data={data} xKey='customer' series={['revenue']} />);

		expect(screen.queryByRole('region', { name: 'Scrollable chart' }) !== null).toBe(scrolls);
		expect(container.querySelector<HTMLElement>('.nao-chart')?.style.height).toBe('920px');
	});
});
