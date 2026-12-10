// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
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
		['the brightness slider', () => changeSlider('Brightness', '99'), '#fc0000'],
		['the saturation slider', () => changeSlider('Saturation', '99'), '#ff0303'],
		['the hue slider', () => changeSlider('Hue', '120'), '#00ff00'],
	])('picks a custom colour visually with %s', (_, pick, expected) => {
		const onChange = openPicker('#ff0000');

		pick();

		expect(onChange).toHaveBeenLastCalledWith(expected);
	});

	it('follows a drag across the area only once it is pressed, keeping the hue through white', () => {
		const onChange = vi.fn();
		render(<ControlledPicker initialValue='#00ff00' onChange={onChange} />);
		fireEvent.click(screen.getByRole('button', { name: 'Series color' }));
		const area = stubColorArea();

		fireEvent.pointerMove(area, { clientX: 0, clientY: 0, pointerId: 1 });
		expect(onChange).not.toHaveBeenCalled();

		fireEvent.pointerDown(area, { clientX: 50, clientY: 50, pointerId: 1 });
		fireEvent.pointerMove(area, { clientX: 0, clientY: 0, pointerId: 1 });

		expect(onChange).toHaveBeenLastCalledWith('#ffffff');
		expect(slider('Hue').value).toBe('120');
	});
});

function ControlledPicker({ initialValue, onChange }: { initialValue: string; onChange: (color: string) => void }) {
	const [value, setValue] = useState(initialValue);
	return (
		<SeriesColorPicker
			value={value}
			palette={BRAND_PALETTE}
			onChange={(color) => {
				setValue(color);
				onChange(color);
			}}
		/>
	);
}

function openPicker(value: string) {
	const onChange = vi.fn();
	render(<SeriesColorPicker value={value} palette={BRAND_PALETTE} onChange={onChange} />);
	fireEvent.click(screen.getByRole('button', { name: 'Series color' }));
	return onChange;
}

function slider(name: string): HTMLInputElement {
	return screen.getByRole('slider', { name }) as HTMLInputElement;
}

function changeSlider(name: string, value: string) {
	fireEvent.change(slider(name), { target: { value } });
}

/** jsdom has neither layout nor pointer capture, so the area gets a 100px box and a capture that tracks presses. */
function stubColorArea(): HTMLElement {
	const area = slider('Saturation').parentElement as HTMLElement;
	const captured = new Set<number>();
	vi.spyOn(area, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 100, 100));
	area.setPointerCapture = (pointerId) => captured.add(pointerId);
	area.hasPointerCapture = (pointerId) => captured.has(pointerId);
	return area;
}

function pressArea(clientX: number, clientY: number) {
	fireEvent.pointerDown(stubColorArea(), { clientX, clientY, pointerId: 1 });
}

function swatchColors(group: string): string[] {
	return within(screen.getByRole('group', { name: group }))
		.getAllByRole('button')
		.map((button) => button.getAttribute('aria-label') ?? '');
}
