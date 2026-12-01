import {
	addDays,
	addYears,
	differenceInCalendarDays,
	endOfMonth,
	endOfYear,
	format,
	isAfter,
	isBefore,
	isSameDay,
	isValid,
	parse,
	startOfDay,
	startOfMonth,
	startOfQuarter,
	startOfYear,
	subDays,
	subMonths,
	subYears,
} from 'date-fns';
import type { DateRange } from 'react-day-picker';

export type DateRangeField = 'start' | 'end';

export type DateRangePreset = {
	id: string;
	label: string;
	getRange: (today: Date) => { from: Date; to: Date };
};

export type DateRangeSelection = {
	range: DateRange | undefined;
	activeField: DateRangeField | null;
	presetId?: string;
};

export type CalendarBounds = { startMonth: Date; endMonth: Date };

export type TypedDateResult = { selection: DateRangeSelection; date: Date } | { error: string };

export type TypedDatePart = 'day' | 'month' | 'year';

const CALENDAR_YEARS_BACK = 100;
const CALENDAR_YEARS_AHEAD = 10;
const TYPED_DATE_SEPARATOR = '/';
const DEFAULT_TYPED_DATE_ORDER: TypedDatePart[] = ['month', 'day', 'year'];
const TYPED_DATE_PARTS: Record<TypedDatePart, { length: number; placeholder: string; pattern: string }> = {
	day: { length: 2, placeholder: 'DD', pattern: 'dd' },
	month: { length: 2, placeholder: 'MM', pattern: 'MM' },
	year: { length: 4, placeholder: 'YYYY', pattern: 'yyyy' },
};

export const DATE_RANGE_PRESETS: DateRangePreset[] = [
	{ id: 'today', label: 'Today', getRange: (today) => ({ from: today, to: today }) },
	{
		id: 'yesterday',
		label: 'Yesterday',
		getRange: (today) => ({ from: subDays(today, 1), to: subDays(today, 1) }),
	},
	{ id: 'last-7-days', label: 'Last 7 days', getRange: (today) => ({ from: subDays(today, 6), to: today }) },
	{ id: 'last-30-days', label: 'Last 30 days', getRange: (today) => ({ from: subDays(today, 29), to: today }) },
	{ id: 'this-month', label: 'This month', getRange: (today) => ({ from: startOfMonth(today), to: today }) },
	{
		id: 'last-month',
		label: 'Last month',
		getRange: (today) => ({
			from: startOfMonth(subMonths(today, 1)),
			to: endOfMonth(subMonths(today, 1)),
		}),
	},
	{ id: 'this-quarter', label: 'This quarter', getRange: (today) => ({ from: startOfQuarter(today), to: today }) },
	{ id: 'year-to-date', label: 'Year to date', getRange: (today) => ({ from: startOfYear(today), to: today }) },
	{
		id: 'last-12-months',
		label: 'Last 12 months',
		getRange: (today) => ({ from: addDays(subYears(today, 1), 1), to: today }),
	},
	{
		id: 'last-year',
		label: 'Last year',
		getRange: (today) => ({ from: startOfYear(subYears(today, 1)), to: endOfYear(subYears(today, 1)) }),
	},
];

export function findMatchingPreset(
	range: DateRange | undefined,
	today: Date = startOfDay(new Date()),
): DateRangePreset | undefined {
	if (!range?.from || !range.to) {
		return undefined;
	}
	const { from, to } = range;
	return DATE_RANGE_PRESETS.find((preset) => {
		const presetRange = preset.getRange(today);
		return isSameDay(presetRange.from, from) && isSameDay(presetRange.to, to);
	});
}

export function selectDay(selection: DateRangeSelection, day: Date): DateRangeSelection {
	const { range, activeField } = selection;

	if (activeField === 'start') {
		const keptEnd = range?.to && !isBefore(range.to, day) ? range.to : undefined;
		return { range: { from: day, to: keptEnd }, activeField: keptEnd ? null : 'end' };
	}

	if (activeField === 'end' && range?.from && !isBefore(day, range.from)) {
		return { range: { from: range.from, to: day }, activeField: null };
	}

	return { range: { from: day, to: undefined }, activeField: 'end' };
}

export function applyTypedDate(
	selection: DateRangeSelection,
	field: DateRangeField,
	text: string,
	bounds: CalendarBounds,
	order: TypedDatePart[],
): TypedDateResult {
	const maskedText = maskTypedDate(text, order, bounds);
	if (!isTypedDateComplete(maskedText, order)) {
		return { error: `Type the full date as ${getTypedDatePlaceholder(order)}` };
	}
	const date = parse(maskedText, getTypedDatePattern(order), new Date());
	if (!isValid(date)) {
		return { error: "This date doesn't exist" };
	}
	const start = selection.range?.from;
	if (field === 'end' && start && isBefore(date, start)) {
		return { error: 'The end date must be on or after the start date' };
	}
	return { date, selection: selectDay({ ...selection, activeField: field }, date) };
}

export function getCalendarBounds(today: Date = startOfDay(new Date())): CalendarBounds {
	return {
		startMonth: startOfYear(subYears(today, CALENDAR_YEARS_BACK)),
		endMonth: endOfYear(addYears(today, CALENDAR_YEARS_AHEAD)),
	};
}

export function getTypedDateOrder(locale?: string): TypedDatePart[] {
	const order = new Intl.DateTimeFormat(locale, { day: '2-digit', month: '2-digit', year: 'numeric' })
		.formatToParts(new Date(2016, 2, 15))
		.map((part) => part.type)
		.filter(isTypedDatePart);
	return order.length === DEFAULT_TYPED_DATE_ORDER.length ? order : DEFAULT_TYPED_DATE_ORDER;
}

/**
 * Keeps only the digits that can still lead to a valid day, month and year.
 * Existing separators pin each part in place so it can be edited mid-text,
 * and only the digits after the last separator flow into the next parts.
 */
export function maskTypedDate(text: string, order: TypedDatePart[], bounds: CalendarBounds): string {
	const pieces = text.split(/\D/);
	const lastPiece = pieces.pop() ?? '';
	const pinnedSegments = pieces
		.slice(0, order.length)
		.map((piece, index) =>
			typeIntoPart(piece, order[index], bounds, index === pieces.length - 1 && lastPiece === ''),
		);
	const flowingSegments = typeAcrossParts(lastPiece, order.slice(pinnedSegments.length), bounds);
	return joinSegments([...pinnedSegments, ...flowingSegments]);
}

export function isTypedDateComplete(text: string, order: TypedDatePart[]): boolean {
	return text.length === getTypedDatePlaceholder(order).length;
}

export function formatTypedDate(date: Date | undefined, order: TypedDatePart[]): string {
	return date ? format(date, getTypedDatePattern(order)) : '';
}

export function getTypedDatePlaceholder(order: TypedDatePart[]): string {
	return order.map((part) => TYPED_DATE_PARTS[part].placeholder).join(TYPED_DATE_SEPARATOR);
}

function getTypedDatePattern(order: TypedDatePart[]): string {
	return order.map((part) => TYPED_DATE_PARTS[part].pattern).join(TYPED_DATE_SEPARATOR);
}

function typeIntoPart(digits: string, part: TypedDatePart, bounds: CalendarBounds, isClosed: boolean): string {
	let segment = '';
	for (const digit of digits) {
		if (segment.length === TYPED_DATE_PARTS[part].length) {
			break;
		}
		segment = appendDigit(segment, digit, part, bounds);
	}
	return isClosed ? padSegment(segment, part, bounds) : segment;
}

function typeAcrossParts(digits: string, parts: TypedDatePart[], bounds: CalendarBounds): string[] {
	const segments: string[] = [];
	let segment = '';
	for (const digit of digits) {
		const part = parts[segments.length];
		if (!part) {
			break;
		}
		segment = appendDigit(segment, digit, part, bounds);
		if (segment.length === TYPED_DATE_PARTS[part].length) {
			segments.push(segment);
			segment = '';
		}
	}
	return segment ? [...segments, segment] : segments;
}

function appendDigit(segment: string, digit: string, part: TypedDatePart, bounds: CalendarBounds): string {
	const candidate = segment + digit;
	if (canCompleteSegment(candidate, part, bounds)) {
		return candidate;
	}
	const paddedCandidate = padSegment(candidate, part, bounds);
	return paddedCandidate === candidate ? segment : paddedCandidate;
}

function padSegment(segment: string, part: TypedDatePart, bounds: CalendarBounds): string {
	const paddedSegment = segment.padStart(TYPED_DATE_PARTS[part].length, '0');
	return segment && canCompleteSegment(paddedSegment, part, bounds) ? paddedSegment : segment;
}

function joinSegments(segments: string[]): string {
	const filledSegments = [...segments];
	while (filledSegments.length > 0 && !filledSegments.at(-1)) {
		filledSegments.pop();
	}
	return filledSegments.join(TYPED_DATE_SEPARATOR);
}

function canCompleteSegment(segment: string, part: TypedDatePart, bounds: CalendarBounds): boolean {
	const { min, max } = getTypedDatePartRange(part, bounds);
	const scale = 10 ** (TYPED_DATE_PARTS[part].length - segment.length);
	const lowestValue = Number(segment) * scale;
	const highestValue = lowestValue + scale - 1;
	return lowestValue <= max && highestValue >= min;
}

function getTypedDatePartRange(part: TypedDatePart, bounds: CalendarBounds): { min: number; max: number } {
	switch (part) {
		case 'day':
			return { min: 1, max: 31 };
		case 'month':
			return { min: 1, max: 12 };
		case 'year':
			return { min: bounds.startMonth.getFullYear(), max: bounds.endMonth.getFullYear() };
	}
}

function isTypedDatePart(type: string): type is TypedDatePart {
	return type in TYPED_DATE_PARTS;
}

export function getPreviewRange(selection: DateRangeSelection, hoveredDay: Date | undefined): DateRange | undefined {
	const from = selection.range?.from;
	if (selection.activeField !== 'end' || !from || !hoveredDay || !isAfter(hoveredDay, from)) {
		return undefined;
	}
	return { from, to: hoveredDay };
}

export function countRangeDays(range: DateRange | undefined): number {
	if (!range?.from || !range.to) {
		return 0;
	}
	return differenceInCalendarDays(range.to, range.from) + 1;
}

export function formatRangeDate(date: Date | undefined): string {
	return date ? format(date, 'MMM d, yyyy') : '';
}

export function formatShortRange(range: DateRange): string {
	if (!range.from || !range.to) {
		return formatRangeDate(range.from);
	}
	const sameYear = range.from.getFullYear() === range.to.getFullYear();
	const fromLabel = format(range.from, sameYear ? 'MMM d' : 'MMM d, yyyy');
	return `${fromLabel} – ${format(range.to, 'MMM d, yyyy')}`;
}

export function getInitialMonth(
	range: DateRange | undefined,
	numberOfMonths: number,
	today: Date = startOfDay(new Date()),
): Date {
	const lastVisibleDay = range?.to ?? range?.from ?? today;
	return startOfMonth(subMonths(lastVisibleDay, numberOfMonths - 1));
}
