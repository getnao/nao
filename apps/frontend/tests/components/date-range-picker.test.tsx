// @vitest-environment jsdom

import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver } from '../helpers/browser-stubs';
import { DateRangePicker } from '@/components/date-range-picker';

stubResizeObserver();
vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener() {}, removeEventListener() {} }));

afterEach(() => {
	cleanup();
});

describe('DateRangePicker', () => {
	it('keeps Apply disabled while a typed date does not exist', () => {
		const onChange = vi.fn();
		render(
			<DateRangePicker value={{ from: new Date(2016, 2, 1), to: new Date(2016, 2, 10) }} onChange={onChange} />,
		);
		fireEvent.click(screen.getByRole('button', { name: /Mar 1/ }));

		const startInput = screen.getByLabelText('Start date');
		fireEvent.change(startInput, { target: { value: typeDate(startInput, '31', '04', '2016') } });

		expect(screen.getByRole('alert').textContent).toBe("This date doesn't exist");
		const applyButton = screen.getByRole('button', { name: 'Apply' });
		expect(applyButton.hasAttribute('disabled')).toBe(true);
		fireEvent.click(applyButton);
		expect(onChange).not.toHaveBeenCalled();
	});
});

function typeDate(input: HTMLElement, day: string, month: string, year: string): string {
	return (input.getAttribute('placeholder') ?? '').replace('DD', day).replace('MM', month).replace('YYYY', year);
}
