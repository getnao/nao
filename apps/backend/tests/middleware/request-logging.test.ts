import { Writable } from 'node:stream';

import { initTRPC, TRPCError } from '@trpc/server';
import { fastifyTRPCPlugin } from '@trpc/server/adapters/fastify';
import fastify from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import type { App } from '../../src/app';
import {
	recordTrpcRequestError,
	registerRequestLogging,
	requestLoggingOptions,
} from '../../src/middleware/request-logging';
import { insertLog } from '../../src/queries/log.queries';
import { authRoutes } from '../../src/routes/auth';
import { HandlerError } from '../../src/utils/error';

vi.mock('../../src/auth', () => ({
	getAuth: async () => ({
		async handler() {
			throw new Error(sampleValue);
		},
	}),
}));
vi.mock('../../src/queries/log.queries', () => ({ insertLog: vi.fn() }));
vi.mock('../../src/utils/schedule-task', () => ({
	scheduleTask: (task: () => Promise<unknown>) => {
		void task();
	},
}));

const sampleValue = 'sample-request-value';

describe('request logging', () => {
	let app: App;
	let fastifyOutput: string;

	beforeEach(() => {
		vi.mocked(insertLog).mockClear();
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
		for (const route of ['/api/health', '/api/backoffice/logs', '/api/trpc/:path']) {
			app.get(route, async () => {
				return { ok: true };
			});
		}
	});

	afterEach(async () => {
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
		const message = `GET ${route} ${statusCode}`;
		const context = {
			method: 'GET',
			route,
			statusCode,
			requestId: expect.any(String),
			elapsed: expect.any(Number),
		};

		expect(response.statusCode).toBe(statusCode);
		expect(insertLog).toHaveBeenCalledExactlyOnceWith({
			level,
			source: 'http',
			userId,
			projectId: undefined,
			message,
			context,
		});
		expect(JSON.parse(fastifyOutput)).toMatchObject({ ...context, msg: message });
		expect(console.log).not.toHaveBeenCalled();
		expect(console.error).not.toHaveBeenCalled();
		expect(JSON.stringify(vi.mocked(insertLog).mock.calls)).not.toContain(sampleValue);
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it('uses a fixed label for an unmatched request', async () => {
		const response = await app.inject({ url: `/${sampleValue}?view=${sampleValue}` });

		expect(response.statusCode).toBe(404);
		expect(fastifyOutput).toContain('GET unmatched 404');
		expect(fastifyOutput).not.toContain(sampleValue);
		expect(insertLog).not.toHaveBeenCalled();
	});

	it('logs authentication failures without the exception text', async () => {
		app.register(authRoutes, { prefix: '/api' });

		const response = await app.inject({ url: `/api/auth/example?view=${sampleValue}` });

		expect(response.statusCode).toBe(500);
		expect(response.json()).toMatchObject({ code: 'AUTH_FAILURE' });
		expect(fastifyOutput).toContain('Authentication Error');
		expect(fastifyOutput).toContain('GET /api/auth/* 500');
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it.each(['/api/health', '/api/backoffice/logs', '/api/trpc/chat.list,log.listLogs'])(
		'keeps %s out of the database log',
		async (path) => {
			const response = await app.inject({ url: `${path}?view=${sampleValue}` });

			expect(response.statusCode).toBe(200);
			expect(insertLog).not.toHaveBeenCalled();
			expect(fastifyOutput).not.toContain(sampleValue);
		},
	);

	it('does not skip a request containing the log poll name only in its query', async () => {
		await app.inject({ url: '/api/trpc/chat.list?view=log.listLogs' });

		expect(insertLog).toHaveBeenCalledOnce();
	});

	it.each<[string, TRPCError['code'][], number]>([
		['an unauthorized streamed call', ['UNAUTHORIZED'], 401],
		['a rate-limited streamed call', ['TOO_MANY_REQUESTS'], 429],
		['a mixed batch with a server failure', ['FORBIDDEN', 'INTERNAL_SERVER_ERROR'], 500],
	])('logs %s with its real status instead of 200', async (_case, codes, expectedStatus) => {
		app.get('/api/trpc-stream/:path', async (request) => {
			for (const code of codes) {
				recordTrpcRequestError(request, new TRPCError({ code, message: sampleValue }));
			}
			return { ok: true };
		});

		const response = await app.inject({ url: `/api/trpc-stream/chat.get?view=${sampleValue}` });

		expect(response.statusCode).toBe(200);
		expect(insertLog).not.toHaveBeenCalled();
		expect(JSON.parse(fastifyOutput)).toMatchObject({
			level: 50,
			route: '/api/trpc-stream/:path',
			statusCode: expectedStatus,
			trpcErrorCodes: codes,
			msg: `GET /api/trpc-stream/:path ${expectedStatus}`,
		});
		expect(fastifyOutput).not.toContain(sampleValue);
	});

	it('captures streamed tRPC batch errors before onResponse and sets no-store cache headers', async () => {
		const t = initTRPC.create();
		const testRouter = t.router({
			fast: t.procedure.query(() => ({ ok: true })),
			fail: t.procedure.query(() => {
				throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: sampleValue });
			}),
		});
		const streamApp = fastify({
			...requestLoggingOptions,
			logger: {
				stream: new Writable({
					write(chunk, _encoding, done) {
						fastifyOutput += String(chunk);
						done();
					},
				}),
			},
		});
		registerRequestLogging(streamApp, []);
		streamApp.register(fastifyTRPCPlugin, {
			prefix: '/api/trpc',
			trpcOptions: {
				router: testRouter,
				responseMeta() {
					return { headers: new Headers([['cache-control', 'private, no-store']]) };
				},
				onError({ error, req }) {
					recordTrpcRequestError(req, error);
				},
			},
		});

		try {
			const response = await streamApp.inject({
				method: 'GET',
				url: '/api/trpc/fast,fail?batch=1',
				headers: { 'trpc-accept': 'application/jsonl' },
			});

			expect(response.statusCode).toBe(200);
			expect(response.headers['cache-control']).toBe('private, no-store');
			expect(insertLog).not.toHaveBeenCalled();
			expect(JSON.parse(fastifyOutput)).toMatchObject({
				level: 50,
				statusCode: 429,
				trpcErrorCodes: ['TOO_MANY_REQUESTS'],
				msg: 'GET /api/trpc/:path 429',
			});
			expect(fastifyOutput).not.toContain(sampleValue);
		} finally {
			await streamApp.close();
		}
	});
});
