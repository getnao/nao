import { describe, expect, it } from 'vitest';

import type { TypedDatePart } from '@/lib/date-range';
import {
	DATE_RANGE_PRESETS,
	applyTypedDate,
	countRangeDays,
	findMatchingPreset,
	formatShortRange,
	formatTypedDate,
	getCalendarBounds,
	getInitialMonth,
	getPreviewRange,
	getTypedDateOrder,
	maskTypedDate,
	selectDay,
} from '@/lib/date-range';

const today = new Date(2026, 9, 19);
const day = (month: number, date: number) => new Date(2026, month - 1, date);
const bounds = getCalendarBounds(today);
const dayFirst: TypedDatePart[] = ['day', 'month', 'year'];

describe('selectDay', () => {
	it('guides the user from start date to end date', () => {
		const afterStart = selectDay({ range: undefined, activeField: 'start' }, day(10, 3));
		expect(afterStart).toEqual({ range: { from: day(10, 3), to: undefined }, activeField: 'end' });

		const afterEnd = selectDay(afterStart, day(10, 12));
		expect(afterEnd).toEqual({ range: { from: day(10, 3), to: day(10, 12) }, activeField: null });
	});

	it('restarts the range when the end date is before the start date', () => {
		const selection = selectDay({ range: { from: day(10, 10), to: undefined }, activeField: 'end' }, day(10, 2));
		expect(selection).toEqual({ range: { from: day(10, 2), to: undefined }, activeField: 'end' });
	});

	it('forgets the chosen preset once a day is picked', () => {
		const selection = selectDay(
			{ range: { from: day(10, 1), to: day(10, 19) }, activeField: null, presetId: 'this-quarter' },
			day(10, 8),
		);
		expect(selection.presetId).toBeUndefined();
	});

	it('starts a new range when clicking after a complete selection', () => {
		const selection = selectDay({ range: { from: day(10, 1), to: day(10, 5) }, activeField: null }, day(10, 8));
		expect(selection).toEqual({ range: { from: day(10, 8), to: undefined }, activeField: 'end' });
	});

	it('keeps the end date when editing the start date of a valid range', () => {
		const selection = selectDay({ range: { from: day(10, 1), to: day(10, 20) }, activeField: 'start' }, day(10, 4));
		expect(selection).toEqual({ range: { from: day(10, 4), to: day(10, 20) }, activeField: null });
	});
});

describe('getTypedDateOrder', () => {
	it.each<[string, TypedDatePart[]]>([
		['fr-FR', ['day', 'month', 'year']],
		['en-US', ['month', 'day', 'year']],
		['ja-JP', ['year', 'month', 'day']],
	])('follows the %s date order', (locale, order) => {
		expect(getTypedDateOrder(locale)).toEqual(order);
	});
});

describe('maskTypedDate', () => {
	it.each([
		['1', '1'],
		['150', '15/0'],
		['15032016', '15/03/2016'],
		['15a03-2016', '15/03/2016'],
		['15/03/20169', '15/03/2016'],
		['4', '04'],
		['35', '3'],
		['00', '0'],
		['3/', '03'],
		['1513', '15/1'],
		['15/1/', '15/01'],
		['15/03/18', '15/03/1'],
		['15/03/5', '15/03'],
		['15/03/2037', '15/03/203'],
		['2/03/2016', '2/03/2016'],
		['4/03/2016', '04/03/2016'],
		['157/03/2016', '15/03/2016'],
		['15//2016', '15//2016'],
	])('masks "%s" as "%s"', (text, masked) => {
		expect(maskTypedDate(text, dayFirst, bounds)).toBe(masked);
	});

	it('round-trips a formatted date', () => {
		expect(maskTypedDate(formatTypedDate(new Date(2016, 2, 5), dayFirst), dayFirst, bounds)).toBe('05/03/2016');
	});
});

describe('applyTypedDate', () => {
	it.each<[string, TypedDatePart[]]>([
		['15/03/2016', dayFirst],
		['03/15/2016', ['month', 'day', 'year']],
	])('sets the start date typed as "%s"', (text, order) => {
		const result = applyTypedDate({ range: undefined, activeField: 'start' }, 'start', text, bounds, order);
		expect(result).toEqual({
			date: new Date(2016, 2, 15),
			selection: { range: { from: new Date(2016, 2, 15), to: undefined }, activeField: 'end' },
		});
	});

	it.each([
		['15/03', 'Type the full date as DD/MM/YYYY'],
		['01/01/1900', 'Type the full date as DD/MM/YYYY'],
		['2/03/2016', 'Type the full date as DD/MM/YYYY'],
		['30/02/2016', "This date doesn't exist"],
		['31/04/2016', "This date doesn't exist"],
	])('rejects "%s"', (text, error) => {
		const result = applyTypedDate({ range: undefined, activeField: 'start' }, 'start', text, bounds, dayFirst);
		expect(result).toEqual({ error });
	});

	it('rejects an end date before the start date instead of restarting the range', () => {
		const selection = { range: { from: day(10, 10), to: undefined }, activeField: 'end' as const };
		expect(applyTypedDate(selection, 'end', '02/10/2026', bounds, dayFirst)).toEqual({
			error: 'The end date must be on or after the start date',
		});
	});

	it('completes the range when typing the end date', () => {
		const selection = { range: { from: day(10, 1), to: day(10, 5) }, activeField: null };
		const result = applyTypedDate(selection, 'end', '20/10/2026', bounds, dayFirst);
		expect('selection' in result && result.selection).toEqual({
			range: { from: day(10, 1), to: day(10, 20) },
			activeField: null,
		});
	});
});

describe('findMatchingPreset', () => {
	it('recognises a preset range', () => {
		expect(findMatchingPreset({ from: day(9, 20), to: day(10, 19) }, today)?.id).toBe('last-30-days');
		expect(findMatchingPreset({ from: day(9, 1), to: day(9, 30) }, today)?.id).toBe('last-month');
	});

	it('returns nothing for a custom range', () => {
		expect(findMatchingPreset({ from: day(9, 3), to: day(10, 2) }, today)).toBeUndefined();
	});

	it('matches every preset to its own range when no presets overlap', () => {
		const midQuarterDay = day(11, 19);
		for (const preset of DATE_RANGE_PRESETS) {
			const range = preset.getRange(midQuarterDay);
			expect(range.from.getTime()).toBeLessThanOrEqual(range.to.getTime());
			expect(findMatchingPreset(range, midQuarterDay)?.id).toBe(preset.id);
		}
	});
});

describe('getInitialMonth', () => {
	it('shows the range end in the last visible month', () => {
		const range = { from: day(8, 10), to: day(10, 5) };
		expect(getInitialMonth(range, 2, today)).toEqual(day(9, 1));
		expect(getInitialMonth(range, 1, today)).toEqual(day(10, 1));
	});

	it('falls back to today without a selection', () => {
		expect(getInitialMonth(undefined, 2, today)).toEqual(day(9, 1));
	});
});

describe('formatShortRange', () => {
	it('omits the start year when both dates share a year', () => {
		expect(formatShortRange({ from: day(9, 20), to: day(10, 19) })).toBe('Sep 20 – Oct 19, 2026');
		expect(formatShortRange({ from: new Date(2025, 11, 1), to: day(1, 31) })).toBe('Dec 1, 2025 – Jan 31, 2026');
	});
});

describe('getPreviewRange', () => {
	it('previews the hovered span while picking the end date', () => {
		const selection = { range: { from: day(10, 3), to: undefined }, activeField: 'end' as const };
		expect(getPreviewRange(selection, day(10, 9))).toEqual({ from: day(10, 3), to: day(10, 9) });
		expect(getPreviewRange(selection, day(10, 1))).toBeUndefined();
	});
});

describe('countRangeDays', () => {
	it('counts both boundaries', () => {
		expect(countRangeDays({ from: day(10, 1), to: day(10, 1) })).toBe(1);
		expect(countRangeDays({ from: day(9, 20), to: day(10, 19) })).toBe(30);
	});
});
