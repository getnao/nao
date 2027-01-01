import { describe, expect, it } from 'vitest';

import { buildLogsFilename, formatLogsAsText } from '@/lib/log-export';

const exportedAt = new Date('2026-12-16T15:30:45.123Z');

describe('formatLogsAsText', () => {
	it('writes the applied filters and one entry per timestamped line, with its context and extra lines indented below', () => {
		const text = formatLogsAsText(
			{
				logs: [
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
						message: 'Agent run failed\nat runAgent (agent.ts:12)',
						context: { chatId: 'chat-1' },
						createdAt: new Date('2026-12-16T15:01:02.500Z'),
					},
				],
				isTruncated: false,
			},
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
				'    at runAgent (agent.ts:12)',
				'    {',
				'      "chatId": "chat-1"',
				'    }',
				'',
			].join('\n'),
		);
	});

	it('describes an unbounded range', () => {
		expect(formatLogsAsText({ logs: [], isTruncated: false }, { level: 'warn' }, exportedAt)).toContain(
			'Range: beginning to now\nLevel: warn',
		);
	});

	it('warns when older entries were left out of the export', () => {
		const logs = [
			{ level: 'info' as const, source: 'system' as const, message: 'oldest kept', createdAt: exportedAt },
		];

		expect(formatLogsAsText({ logs, isTruncated: true }, {}, exportedAt)).toContain(
			'Entries: 1\nTruncated: only the newest 1 entries are included, older ones before 2026-12-16T15:30:45.123Z were omitted.',
		);
		expect(formatLogsAsText({ logs, isTruncated: false }, {}, exportedAt)).not.toContain('Truncated');
	});
});

describe('buildLogsFilename', () => {
	it('names the file after the export time without characters that file systems reject', () => {
		expect(buildLogsFilename(exportedAt)).toBe('nao-logs-2026-12-16T15-30-45-123Z.txt');
	});
});
