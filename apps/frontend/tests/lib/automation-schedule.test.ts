import { describe, expect, it } from 'vitest';

import { convertCronToUtc } from '@/lib/automation-schedule';

const WINTER = new Date('2026-01-15T12:00:00Z');
const SUMMER = new Date('2026-07-15T12:00:00Z');

describe('convertCronToUtc', () => {
	it.each([
		{ cron: '0 9 * * *', timezone: 'Europe/Paris', date: WINTER, utcCron: '0 8 * * *' },
		{ cron: '0 9 * * *', timezone: 'Europe/Paris', date: SUMMER, utcCron: '0 7 * * *' },
		{ cron: '30 9 * * 1-5', timezone: 'Asia/Kolkata', date: WINTER, utcCron: '0 4 * * 1-5' },
		{ cron: '0 1 * * 1-5', timezone: 'Europe/Paris', date: WINTER, utcCron: '0 0 * * 1-5' },
		{ cron: '30 0 * * 1', timezone: 'Europe/Paris', date: WINTER, utcCron: '30 23 * * 0' },
		{ cron: '0 0 * * 0-4', timezone: 'Europe/Paris', date: WINTER, utcCron: '0 23 * * 0-3,6' },
		{ cron: '0 21 * * 1,3', timezone: 'America/New_York', date: WINTER, utcCron: '0 2 * * 2,4' },
		{ cron: '0 21 * * 6', timezone: 'America/New_York', date: WINTER, utcCron: '0 2 * * 0' },
		{ cron: '0 0 1 * *', timezone: 'Europe/Paris', date: WINTER, utcCron: null },
		{ cron: '0 9 1 * *', timezone: 'Europe/Paris', date: WINTER, utcCron: '0 8 1 * *' },
		{ cron: '0 * * * *', timezone: 'Europe/Paris', date: WINTER, utcCron: null },
		{ cron: '*/5  *  * * *', timezone: 'UTC', date: WINTER, utcCron: '*/5 * * * *' },
		{ cron: '0 0 * * MON', timezone: 'Europe/Paris', date: WINTER, utcCron: null },
		{ cron: '0 9 * * *', timezone: 'Not/AZone', date: WINTER, utcCron: null },
		{ cron: '0 9 * *', timezone: 'UTC', date: WINTER, utcCron: null },
	])('moves "$cron" in $timezone to $utcCron', ({ cron, timezone, date, utcCron }) => {
		expect(convertCronToUtc(cron, timezone, date)).toBe(utcCron);
	});
});
