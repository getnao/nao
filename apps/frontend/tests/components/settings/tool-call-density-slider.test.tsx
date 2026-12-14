// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { ToolCallDensitySlider } from '@/components/settings/tool-call-density-slider';

beforeAll(stubResizeObserver);

afterAll(() => {
	vi.unstubAllGlobals();
});

afterEach(cleanup);

describe('ToolCallDensitySlider', () => {
	it.each([
		['Show nothing', 'calc(0% + 8px)'],
		['Focused', 'calc(33.3333% + 2.6666666666667px)'],
		['Compact', 'calc(66.6667% - 2.6666666666667px)'],
		['Detailed', 'calc(100% - 8px)'],
	])('centers the %s label on the thumb position of its step', (label, left) => {
		render(<ToolCallDensitySlider value='compact' onValueChange={vi.fn()} />);

		expect(screen.getByRole('button', { name: label }).style.left).toBe(left);
	});

	it('previews a density in a tooltip when its label is focused', async () => {
		render(<ToolCallDensitySlider value='detailed' onValueChange={vi.fn()} />);

		fireEvent.focus(screen.getByRole('button', { name: 'Focused' }));

		expect(
			(await screen.findAllByText('All the work folds into a single line you can expand.')).length,
		).toBeGreaterThan(0);
	});
});
