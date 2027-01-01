import { getToolName, isToolUIPart } from './ai';
import { hashValue } from './hash';
import type { UIMessage } from '@nao/backend/chat';

export { labelize, sortByDateKey } from '@nao/shared';

export type RangeOptions = Record<string, { label: string }>;

// TODO: make this dynamic based on the data
export const DATE_RANGE_OPTIONS = {
	'7d': { label: 'Last 7 days' },
	'30d': { label: 'Last 30 days' },
	'3m': { label: 'Last 3 months' },
	'6m': { label: 'Last 6 months' },
	'1y': { label: 'Last year' },
	all: { label: 'All data' },
} satisfies RangeOptions;

export type DateRange = keyof typeof DATE_RANGE_OPTIONS;

/** Filters data by date range preset (relative to the latest date in the data, expects ascending sort) */
export function filterByDateRange<T extends Record<string, any>>(data: T[], xAxisKey: string, range: DateRange): T[] {
	if (range === 'all' || data.length === 0) {
		return data;
	}

	const latestDate = data.at(-1)?.[xAxisKey];
	if (latestDate == null) {
		return data;
	}

	const cutoffDate = new Date(latestDate);
	if (!isValidDate(cutoffDate)) {
		return data;
	}

	switch (range) {
		case '7d':
			cutoffDate.setTime(cutoffDate.getTime() - 7 * 24 * 60 * 60 * 1000);
			break;
		case '30d':
			cutoffDate.setTime(cutoffDate.getTime() - 30 * 24 * 60 * 60 * 1000);
			break;
		case '3m':
			cutoffDate.setMonth(cutoffDate.getMonth() - 3);
			break;
		case '6m':
			cutoffDate.setMonth(cutoffDate.getMonth() - 6);
			break;
		case '1y':
			cutoffDate.setFullYear(cutoffDate.getFullYear() - 1);
			break;
		default:
			return data;
	}

	return data.filter((item) => {
		const dateValue = item[xAxisKey];
		const date = new Date(dateValue);
		if (!isValidDate(date)) {
			return false;
		}

		return date >= cutoffDate;
	});
}

function isValidDate(date: Date): boolean {
	return !isNaN(date.getTime());
}

export const toKey = (value: string) => {
	return hashValue(value);
};

/**
 * Resolves the tooltip header label for a pie slice from its Recharts payload.
 *
 * Pie tooltips have no axis label, so the header must come from the hovered
 * slice's category name (the `nameKey` value) rather than the value data key.
 */
export function resolvePieTooltipLabel(payload?: readonly { name?: unknown }[]): string {
	const name = payload?.[0]?.name;
	return name == null ? '' : String(name);
}

/** Counts the successfully rendered `display_chart` tool calls across a conversation. */
export function countDisplayCharts(messages: UIMessage[]): number {
	let count = 0;
	for (const message of messages) {
		for (const part of message.parts) {
			if (
				isToolUIPart(part) &&
				getToolName(part) === 'display_chart' &&
				part.state === 'output-available' &&
				!(part.output as { error?: string } | undefined)?.error
			) {
				count++;
			}
		}
	}
	return count;
}

const HORIZONTAL_LABEL_GAP = 12;
const ROTATED_LABEL_GAP = 2;
const CHAR_WIDTH_RATIO = 0.6;
const LABEL_ANGLE_SIN = Math.sin((35 * Math.PI) / 180);
const MIN_TICK_FONT = 9;
const MAX_TICK_FONT = 12;
const MAX_TICK_LABEL_HEIGHT = 44;

export interface CategoryAxisLayout {
	compact: boolean;
	fontSize?: number;
	maxLabelChars?: number;
	interval?: number;
}

/**
 * Keeps category labels horizontal while they fit side by side, otherwise slants them at 35°.
 * Slanted labels are parallel, so two neighbours only collide when the perpendicular distance
 * between them (the category width times sin 35°) is smaller than the font, not when a label is
 * wider than its category. Labels are skipped only past that point.
 */
export function resolveCategoryAxisLayout(
	axisWidth: number,
	categoryCount: number,
	longestLabelLength: number,
): CategoryAxisLayout {
	const categoryWidth = axisWidth / Math.max(categoryCount, 1);
	const horizontalLabelWidth = longestLabelLength * MAX_TICK_FONT * CHAR_WIDTH_RATIO + HORIZONTAL_LABEL_GAP;
	if (axisWidth <= 0 || categoryWidth >= horizontalLabelWidth) {
		return { compact: false };
	}

	const labelSpacing = categoryWidth * LABEL_ANGLE_SIN;
	const fontFittingSpacing = labelSpacing - ROTATED_LABEL_GAP;
	const fontFittingLength = MAX_TICK_LABEL_HEIGHT / (longestLabelLength * CHAR_WIDTH_RATIO * LABEL_ANGLE_SIN);
	const fontSize = Math.floor(
		Math.max(MIN_TICK_FONT, Math.min(MAX_TICK_FONT, fontFittingSpacing, fontFittingLength)),
	);
	const maxLabelChars = Math.floor(MAX_TICK_LABEL_HEIGHT / (fontSize * CHAR_WIDTH_RATIO * LABEL_ANGLE_SIN));
	const stride = Math.ceil((fontSize + ROTATED_LABEL_GAP) / labelSpacing);

	return {
		compact: true,
		fontSize,
		maxLabelChars: longestLabelLength > maxLabelChars ? maxLabelChars : undefined,
		interval: stride > 1 ? stride - 1 : undefined,
	};
}
