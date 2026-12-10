import { beforeEach, describe, expect, it, vi } from 'vitest';

import { insertLog, insertLogs } from '../../src/queries/log.queries';
import { describeError, flushLogs, logger, serializeError } from '../../src/utils/logger';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/log.queries', () => ({ insertLog: vi.fn(), insertLogs: vi.fn() }));

describe('logger', () => {
	beforeEach(() => {
		vi.mocked(insertLog).mockClear();
		vi.mocked(insertLogs).mockClear();
	});

	it('records who made the request next to the redacted context', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});

		logger.info('POST /api/deploy 202', { source: 'http', userId: 'user-1', context: { token: 'nao_secret' } });
		await flushLogs();

		expect(insertLogs).toHaveBeenCalledOnce();
		expect(insertLogs).toHaveBeenCalledWith([
			expect.objectContaining({
				userId: 'user-1',
				context: { token: '[REDACTED]' },
				createdAt: expect.any(Date),
			}),
		]);
	});

	it('batches multiple log records into a single insertLogs call on flush', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});

		logger.info('first', { source: 'http' });
		logger.info('second', { source: 'http' });
		logger.info('third', { source: 'http' });
		await flushLogs();

		expect(insertLogs).toHaveBeenCalledOnce();
		expect(vi.mocked(insertLogs).mock.calls[0]?.[0]).toHaveLength(3);
	});

	it('keeps errors and security signals once routine records fill the backlog, and reports the drops', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		let releaseFirstBatch = () => {};
		vi.mocked(insertLogs).mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					releaseFirstBatch = resolve;
				}),
		);

		for (let index = 0; index < 2_050; index += 1) {
			logger.info('flood', { source: 'http', logToConsole: false });
		}
		logger.warn('probe', { source: 'security', logToConsole: false });
		logger.error('boom', { source: 'system', logToConsole: false });
		await vi.waitFor(() => expect(insertLogs).toHaveBeenCalled());
		releaseFirstBatch();
		await flushLogs();

		const messages = vi.mocked(insertLogs).mock.calls.flatMap(([batch]) => batch.map((record) => record.message));
		expect(messages.filter((message) => message === 'flood')).toHaveLength(2_000);
		expect(messages).toEqual(
			expect.arrayContaining(['probe', 'boom', 'Dropped 50 log records while the database was behind.']),
		);
	});

	it('reports dropped records even when no other record follows them', async () => {
		vi.spyOn(console, 'warn').mockImplementation(() => {});
		let releaseFirstBatch = () => {};
		vi.mocked(insertLogs).mockImplementationOnce(
			() =>
				new Promise<void>((resolve) => {
					releaseFirstBatch = resolve;
				}),
		);

		for (let index = 0; index < 2_050; index += 1) {
			logger.info('flood', { source: 'http', logToConsole: false });
		}
		await vi.waitFor(() => expect(insertLogs).toHaveBeenCalled());
		releaseFirstBatch();

		await vi.waitFor(
			() => {
				const messages = vi
					.mocked(insertLogs)
					.mock.calls.flatMap(([batch]) => batch.map((record) => record.message));
				expect(messages).toContain('Dropped 50 log records while the database was behind.');
			},
			{ timeout: 3_000 },
		);
	});

	it('inserts records one by one when their batch is rejected, so one bad row does not drop the others', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		vi.mocked(insertLogs).mockRejectedValueOnce(new Error('invalid byte sequence'));
		vi.mocked(insertLog).mockRejectedValueOnce(new Error('invalid byte sequence'));

		logger.info('bad', { source: 'http' });
		logger.info('good', { source: 'http' });
		await flushLogs();

		expect(insertLog).toHaveBeenCalledTimes(2);
		expect(insertLog).toHaveBeenLastCalledWith(expect.objectContaining({ message: 'good' }));
	});
});

describe('serializeError', () => {
	it('redacts credentials embedded in a URL within the error message', () => {
		const error = new Error(
			'Command failed: git clone --depth 1 https://oauth2:gl-abc123token@gitlab.com/nao/context.git /tmp/dir',
		);
		const serialized = serializeError(error);
		expect(serialized.message).not.toContain('gl-abc123token');
		expect(serialized.message).toBe(
			'Command failed: git clone --depth 1 https://***@gitlab.com/nao/context.git /tmp/dir',
		);
	});

	it('redacts credentials embedded in the stack trace', () => {
		const error = new Error('boom');
		error.stack = 'Error: boom\n    at https://oauth2:secret-token@gitlab.com/nao/context.git:1:1';
		const serialized = serializeError(error);
		expect(serialized.stack).not.toContain('secret-token');
	});

	it('leaves messages without embedded credentials untouched', () => {
		const error = new Error('GitLab API error: 500');
		expect(serializeError(error)).toEqual({
			name: 'Error',
			message: 'GitLab API error: 500',
			stack: error.stack,
		});
	});

	it('redacts non-Error values that stringify to a credentialed URL', () => {
		const serialized = serializeError('failed at https://user:pw@example.com/path');
		expect(serialized.value).toBe('failed at https://***@example.com/path');
	});
});

describe('describeError', () => {
	it('appends the driver error hidden behind a wrapper error', () => {
		const driverError = new Error('Connection terminated unexpectedly');
		const queryError = new Error('Failed query: select count(*) from "user"\nparams: ', { cause: driverError });
		const trpcError = new Error(queryError.message, { cause: queryError });

		expect(describeError(trpcError)).toBe(
			'Failed query: select count(*) from "user"\nparams:  | caused by: Connection terminated unexpectedly',
		);
	});

	it('follows plain-object causes', () => {
		const error = new Error('Failed query', {
			cause: { message: 'pool exhausted', cause: new Error('Connection terminated unexpectedly') },
		});
		expect(describeError(error)).toBe(
			'Failed query | caused by: pool exhausted | caused by: Connection terminated unexpectedly',
		);
	});

	it('returns the message alone when there is no cause', () => {
		expect(describeError(new Error('boom'))).toBe('boom');
	});

	it('stops on cyclic cause chains', () => {
		const error = new Error('loop');
		error.cause = error;
		expect(describeError(error)).toBe('loop');
	});

	it('redacts credentials in causes', () => {
		const error = new Error('clone failed', { cause: new Error('at https://oauth2:secret@gitlab.com/repo.git') });
		expect(describeError(error)).toBe('clone failed | caused by: at https://***@gitlab.com/repo.git');
	});
});
