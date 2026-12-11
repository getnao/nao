import { Writable } from 'node:stream';

import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '../../src/app';
import { registerRequestLogging, requestLoggingOptions } from '../../src/middleware/request-logging';
import { insertLog, insertLogs } from '../../src/queries/log.queries';
import { authRoutes } from '../../src/routes/auth';
import { HandlerError } from '../../src/utils/error';
import { flushLogs } from '../../src/utils/logger';

vi.mock('../../src/auth', () => ({
	getAuth: async () => ({
		async handler() {
			throw new Error(sampleValue);
		},
	}),
}));
vi.mock('../../src/queries/log.queries', () => ({ insertLog: vi.fn(), insertLogs: vi.fn() }));
vi.mock('../../src/utils/schedule-task', () => ({
	scheduleTask: (task: () => Promise<unknown>) => {
		void task();
	},
}));

const sampleValue = 'sample-request-value';

describe('request logging', () => {
	let app: App;
	let fastifyOutput: string;

	beforeEach(async () => {
		await flushLogs();
		vi.mocked(insertLog).mockClear();
		vi.mocked(insertLogs).mockClear();
		vi.spyOn(console, 'log').mockImplementation(() => {});
		vi.spyOn(console, 'error').mockImplementation(() => {});
		fastifyOutput = '';
		app = fastify({
			...requestLoggingOptions,
			logger: {
				stream: new Writable({
					write(chunk, _encoding, done) {
						fastifyOutput += String(chunk);
						done();
					},
				}),
			},
		}).withTypeProvider<ZodTypeProvider>();
		registerRequestLogging(app, ['/api/health', '/api/backoffice/logs']);
		app.setErrorHandler((error, _request, reply) => {
			if (error instanceof HandlerError) {
				return reply.code(error.code).send();
			}
			throw error;
		});
		app.get('/redirect/:name', async (request, reply) => {
			request.actorUserId = 'user-1';
			return reply.redirect('/done');
		});
		app.get('/denied', async () => {
			throw new HandlerError('FORBIDDEN', sampleValue);
		});
		app.get('/broken', async () => {
			throw new Error(sampleValue);
		});
		for (const route of [
			'/api/health',
			'/api/backoffice/logs',
			'/api/trpc/:path',
			'/assets/:file',
			'/favicon.ico',
			'/i/:imageId',
		]) {
			app.get(route, async () => {
				return { ok: true };
			});
		}
		app.get('/assets/broken.js', async () => {
			throw new Error(sampleValue);
		});
	});

	afterEach(async () => {
		await flushLogs();
		await app.close();
		vi.restoreAllMocks();
	});

	it.each([
		[`/redirect/${sampleValue}`, '/redirect/:name', 302, 'info', 'user-1'],
		['/denied', '/denied', 403, 'error', undefined],
		['/broken', '/broken', 500, 'error', undefined],
	])('stores safe metadata for %s', async (path, route, statusCode, level, userId) => {
		const response = await app.inject({
			url: `${path}?view=${sampleValue}`,
			headers: { 'request-id': sampleValue },
		});
		await flushLogs();
		const message = `GET ${route} ${statusCode}`;
		const context = {
			method: 'GET',
			route,
			statusCode,
			requestId: expect.any(String),
			elapsed: expect.any(Number),
		};

		expect(response.statusCode).toBe(statusCode);
		expect(insertLogs).toHaveBeenCalledExactlyOnceWith([
			{
				level,
				source: 'http',
				userId,
				projectId: undefined,
				message,
				context,
				createdAt: expect.any(Date),
			},
		]);
		expect(JSON.parse(fastifyOutput)).toMatchObject({ ...context, msg: message });
		expect(console.log).not.toHaveBeenCalled();
		expect(console.error).not.toHaveBeenCalled();
		expect(JSON.stringify(vi.mocked(insertLogs).mock.calls)).not.toContain(sampleValue);
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it('uses a fixed label for an unmatched request', async () => {
		const response = await app.inject({ url: `/${sampleValue}?view=${sampleValue}` });
		await flushLogs();

		expect(response.statusCode).toBe(404);
		expect(fastifyOutput).toContain('GET unmatched 404');
		expect(fastifyOutput).not.toContain(sampleValue);
		expect(insertLogs).not.toHaveBeenCalled();
	});

	it('logs authentication failures without the exception text', async () => {
		app.register(authRoutes, { prefix: '/api' });

		const response = await app.inject({ url: `/api/auth/example?view=${sampleValue}` });
		await flushLogs();

		expect(response.statusCode).toBe(500);
		expect(response.json()).toMatchObject({ code: 'AUTH_FAILURE' });
		expect(fastifyOutput).toContain('Authentication Error');
		expect(fastifyOutput).toContain('GET /api/auth/* 500');
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it.each([
		'/api/health',
		'/api/backoffice/logs',
		'/api/trpc/chat.list,log.listLogs',
		'/assets/app.js',
		'/favicon.ico',
	])('keeps %s out of the database log', async (path) => {
		const response = await app.inject({ url: `${path}?view=${sampleValue}` });
		await flushLogs();

		expect(response.statusCode).toBe(200);
		expect(insertLogs).not.toHaveBeenCalled();
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it('still logs failing static asset requests to the database log', async () => {
		const response = await app.inject({ url: '/assets/broken.js' });
		await flushLogs();

		expect(response.statusCode).toBe(500);
		expect(insertLogs).toHaveBeenCalledOnce();
	});

	it('logs authenticated image requests, which are not static assets', async () => {
		await app.inject({ url: '/i/image-1' });
		await flushLogs();

		expect(insertLogs).toHaveBeenCalledOnce();
	});

	it('does not skip a request containing the log poll name only in its query', async () => {
		await app.inject({ url: '/api/trpc/chat.list?view=log.listLogs' });
		await flushLogs();

		expect(insertLogs).toHaveBeenCalledOnce();
	});
});
