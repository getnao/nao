import { describe, expect, it } from 'vitest';

import { buildLogsFilename, formatLogsAsText } from '@/lib/log-export';

const exportedAt = new Date('2026-12-16T15:30:45.123Z');

describe('formatLogsAsText', () => {
	it('writes the applied filters and one line per entry, with its context indented below', () => {
		const text = formatLogsAsText(
			[
				{
					level: 'info',
					source: 'http',
					message: 'GET /api/health 200',
					context: {},
					createdAt: '2026-12-16T15:00:00.000Z',
				},
				{
					level: 'error',
					source: 'agent',
					message: 'Agent run failed',
					context: { chatId: 'chat-1' },
					createdAt: new Date('2026-12-16T15:01:02.500Z'),
				},
			],
			{ source: 'http', from: new Date('2026-12-16T14:30:00.000Z'), to: exportedAt },
			exportedAt,
		);

		expect(text).toBe(
			[
				'nao server logs exported at 2026-12-16T15:30:45.123Z',
				'Range: 2026-12-16T14:30:00.000Z to 2026-12-16T15:30:45.123Z',
				'Level: all',
				'Source: http',
				'Entries: 2',
				'',
				'2026-12-16T15:00:00.000Z [INFO] [http] GET /api/health 200',
				'2026-12-16T15:01:02.500Z [ERROR] [agent] Agent run failed',
				'    {',
				'      "chatId": "chat-1"',
				'    }',
				'',
			].join('\n'),
		);
	});

	it('describes an unbounded range', () => {
		expect(formatLogsAsText([], { level: 'warn' }, exportedAt)).toContain('Range: beginning to now\nLevel: warn');
	});
});

describe('buildLogsFilename', () => {
	it('names the file after the export time without characters that file systems reject', () => {
		expect(buildLogsFilename(exportedAt)).toBe('nao-logs-2026-12-16T15-30-45-123Z.txt');
	});
});
