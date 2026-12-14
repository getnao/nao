const MINUTES_PER_HOUR = 60;
const MINUTES_PER_DAY = 24 * MINUTES_PER_HOUR;
const DAYS_PER_WEEK = 7;

/**
 * The cron of a schedule run in `timezone`, moved to UTC with the offset the timezone has at `date`.
 * Null when a single cron cannot say it, as when the time is not fixed or the move changes the day of a month.
 */
export function convertCronToUtc(cron: string, timezone: string, date: Date): string | null {
	const fields = cron.trim().split(/\s+/);
	const offset = getTimezoneOffsetMinutes(timezone, date);
	if (fields.length !== 5 || offset === null) {
		return null;
	}
	if (offset === 0) {
		return fields.join(' ');
	}
	const [minute, hour, dayOfMonth, month, dayOfWeek] = fields;
	if (!isNumber(minute) || !isNumber(hour)) {
		return null;
	}
	const utcMinutes = Number(hour) * MINUTES_PER_HOUR + Number(minute) - offset;
	const dayShift = Math.floor(utcMinutes / MINUTES_PER_DAY);
	const minuteOfDay = utcMinutes - dayShift * MINUTES_PER_DAY;
	if (dayShift !== 0 && (dayOfMonth !== '*' || month !== '*')) {
		return null;
	}
	const utcDayOfWeek = shiftDaysOfWeek(dayOfWeek, dayShift);
	if (utcDayOfWeek === null) {
		return null;
	}
	const utcTime = [minuteOfDay % MINUTES_PER_HOUR, Math.floor(minuteOfDay / MINUTES_PER_HOUR)];
	return [...utcTime, dayOfMonth, month, utcDayOfWeek].join(' ');
}

function getTimezoneOffsetMinutes(timezone: string, date: Date): number | null {
	const instant = Math.floor(date.getTime() / 60_000) * 60_000;
	try {
		const parts = new Intl.DateTimeFormat('en-US', {
			timeZone: timezone,
			hourCycle: 'h23',
			year: 'numeric',
			month: 'numeric',
			day: 'numeric',
			hour: 'numeric',
			minute: 'numeric',
		}).formatToParts(instant);
		const part = (type: Intl.DateTimeFormatPartTypes) => Number(parts.find((p) => p.type === type)?.value);
		const wallClock = Date.UTC(part('year'), part('month') - 1, part('day'), part('hour'), part('minute'));
		return Math.round((wallClock - instant) / 60_000);
	} catch {
		return null;
	}
}

function shiftDaysOfWeek(field: string, dayShift: number): string | null {
	if (dayShift === 0 || field === '*') {
		return field;
	}
	const days = expandDaysOfWeek(field);
	if (!days) {
		return null;
	}
	const shiftedDays = days.map((day) => (((day + dayShift) % DAYS_PER_WEEK) + DAYS_PER_WEEK) % DAYS_PER_WEEK);
	return collapseDaysOfWeek([...new Set(shiftedDays)].sort((left, right) => left - right));
}

function expandDaysOfWeek(field: string): number[] | null {
	const days: number[] = [];
	for (const item of field.split(',')) {
		const range = item.match(/^([0-7])(?:-([0-7]))?$/);
		if (!range) {
			return null;
		}
		const first = Number(range[1]);
		const last = Number(range[2] ?? range[1]);
		for (let day = first; day <= last; day++) {
			days.push(day % DAYS_PER_WEEK);
		}
	}
	return days.length > 0 ? days : null;
}

function collapseDaysOfWeek(days: number[]): string {
	const items: string[] = [];
	let start = 0;
	while (start < days.length) {
		let end = start;
		while (end + 1 < days.length && days[end + 1] === days[end] + 1) {
			end++;
		}
		items.push(end - start >= 2 ? `${days[start]}-${days[end]}` : days.slice(start, end + 1).join(','));
		start = end + 1;
	}
	return items.join(',');
}

function isNumber(field: string): boolean {
	return /^\d{1,2}$/.test(field);
}
