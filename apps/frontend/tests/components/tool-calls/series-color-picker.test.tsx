// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { SeriesColorPicker } from '@/components/tool-calls/series-color-picker';

const BRAND_PALETTE = ['#522BFF', '#00c2a8', '#522bff', '#ef4444'];

describe('SeriesColorPicker', () => {
	beforeEach(() => {
		stubResizeObserver();
	});

	afterEach(() => {
		cleanup();
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	it('lists the chart palette first, deduplicated, and keeps its colours out of the basic colours', () => {
		openPicker('#00c2a8');

		const groups = screen.getAllByRole('group');
		expect(groups.map((group) => group.getAttribute('aria-label'))).toEqual(['Chart palette', 'Basic colors']);
		expect(swatchColors('Chart palette')).toEqual(['#522bff', '#00c2a8', '#ef4444']);
		expect(swatchColors('Basic colors')).not.toContain('#ef4444');
		expect(swatchColors('Basic colors').length).toBeGreaterThan(0);
	});

	it('marks the current colour as selected', () => {
		openPicker('#00C2A8');

		const palette = within(screen.getByRole('group', { name: 'Chart palette' }));
		expect(palette.getByRole('button', { name: '#00c2a8' }).getAttribute('aria-pressed')).toBe('true');
		expect(palette.getByRole('button', { name: '#522bff' }).getAttribute('aria-pressed')).toBe('false');
	});

	it.each([
		['Chart palette', '#522bff'],
		['Basic colors', '#3b82f6'],
	])('reports a colour picked from the %s and closes', (group, color) => {
		const onChange = openPicker('#00c2a8');

		fireEvent.click(within(screen.getByRole('group', { name: group })).getByRole('button', { name: color }));

		expect(onChange).toHaveBeenCalledWith(color);
		expect(screen.queryByRole('group', { name: 'Chart palette' })).toBeNull();
	});

	it.each([
		['#ABCDEF', '#abcdef'],
		['123456', '#123456'],
	])('commits the custom hex %s', (typed, expected) => {
		const onChange = openPicker('#00c2a8');

		fireEvent.change(screen.getByRole('textbox', { name: 'Hex color' }), { target: { value: typed } });

		expect(onChange).toHaveBeenCalledWith(expected);
	});

	it('ignores an incomplete custom hex', () => {
		const onChange = openPicker('#00c2a8');

		fireEvent.change(screen.getByRole('textbox', { name: 'Hex color' }), { target: { value: '#12' } });

		expect(onChange).not.toHaveBeenCalled();
	});

	it.each([
		['a press in the middle of the area', () => pressArea(50, 25), '#bf6060'],
		['ArrowDown', () => fireEvent.keyDown(colorArea(), { key: 'ArrowDown' }), '#fc0000'],
		['ArrowLeft', () => fireEvent.keyDown(colorArea(), { key: 'ArrowLeft' }), '#ff0303'],
		['the hue slider', () => fireEvent.change(hueSlider(), { target: { value: '120' } }), '#00ff00'],
	])('picks a custom colour visually with %s', (_, pick, expected) => {
		const onChange = openPicker('#ff0000');

		pick();

		expect(onChange).toHaveBeenLastCalledWith(expected);
	});

	it('keeps the hue after the colour is dragged to white', () => {
		const onChange = vi.fn();
		const { rerender } = render(<SeriesColorPicker value='#00ff00' palette={BRAND_PALETTE} onChange={onChange} />);
		fireEvent.click(screen.getByRole('button', { name: 'Series color' }));

		pressArea(0, 0);
		rerender(<SeriesColorPicker value='#ffffff' palette={BRAND_PALETTE} onChange={onChange} />);

		expect(onChange).toHaveBeenLastCalledWith('#ffffff');
		expect(hueSlider().value).toBe('120');
	});
});

function openPicker(value: string) {
	const onChange = vi.fn();
	render(<SeriesColorPicker value={value} palette={BRAND_PALETTE} onChange={onChange} />);
	fireEvent.click(screen.getByRole('button', { name: 'Series color' }));
	return onChange;
}

function colorArea(): HTMLElement {
	return screen.getByRole('slider', { name: 'Saturation and brightness' });
}

function hueSlider(): HTMLInputElement {
	return screen.getByRole('slider', { name: 'Hue' }) as HTMLInputElement;
}

function pressArea(clientX: number, clientY: number) {
	const area = colorArea();
	vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
	area.setPointerCapture = vi.fn();
	fireEvent.pointerDown(area, { clientX, clientY, pointerId: 1 });
}

function swatchColors(group: string): string[] {
	return within(screen.getByRole('group', { name: group }))
		.getAllByRole('button')
		.map((button) => button.getAttribute('aria-label') ?? '');
}
