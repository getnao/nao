import { describe, expect, it, vi } from 'vitest';

import { insertLog } from '../../src/queries/log.queries';
import { describeError, logger, serializeError } from '../../src/utils/logger';

vi.mock('../../src/db/db', () => ({ db: {} }));
vi.mock('../../src/queries/log.queries', () => ({ insertLog: vi.fn() }));

describe('logger', () => {
	it('records who made the request next to the redacted context', async () => {
		vi.spyOn(console, 'log').mockImplementation(() => {});

		logger.info('POST /api/deploy 202', { source: 'http', userId: 'user-1', context: { token: 'nao_secret' } });

		await vi.waitFor(() => expect(insertLog).toHaveBeenCalledOnce());
		expect(insertLog).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'user-1', context: { token: '[REDACTED]' } }),
		);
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

	it('redacts messages and causes inside an aggregate error', () => {
		const error = new AggregateError([
			new Error('cleanup failed', { cause: new Error('Stripe request failed: token=private-key') }),
			new Error('warning failed at https://user:pw@example.com/path'),
		]);

		expect(serializeError(error)).toMatchObject({
			errors: [
				{ message: 'cleanup failed', cause: { message: 'Stripe request failed: token=***' } },
				{ message: 'warning failed at https://***@example.com/path' },
			],
		});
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

	it.each([
		['password=hunter2', 'password=***'],
		['pwd: hunter2', 'pwd: ***'],
		['secret="top secret"', 'secret="***"'],
		["token='abc123'", "token='***'"],
		['request failed {"password":"hun\\"ter2","user":"ana"}', 'request failed {"password":"***","user":"ana"}'],
		['api_key=sk-test', 'api_key=***'],
		['access_token=abc client_secret=xyz max_tokens=10', 'access_token=*** client_secret=*** max_tokens=10'],
		['private-key: key-data', 'private-key: ***'],
		['Authorization: Bearer abc.def.ghi', 'Authorization: Bearer ***'],
	])('redacts secret in %s', (message, expected) => {
		expect(describeError(new Error(message))).toBe(expected);
	});
});
