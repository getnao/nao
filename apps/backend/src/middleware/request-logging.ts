import { type FastifyInstance, type FastifyRequest, LogController } from 'fastify';

import { logger } from '../utils/logger';

export const requestLoggingOptions = {
	logController: new LogController({ disableRequestLogging: true }),
	requestIdHeader: false,
} as const;

export function registerRequestLogging(app: FastifyInstance, databaseExcludedRoutes: readonly string[]): void {
	const failedRequests = new WeakSet<FastifyRequest>();

	app.addHook('onError', async (request) => {
		failedRequests.add(request);
	});

	app.addHook('onResponse', async (request, reply) => {
		const route = request.routeOptions.url ?? 'unmatched';
		const context = {
			method: request.method,
			route,
			requestId: request.id,
			statusCode: reply.statusCode,
			elapsed: reply.elapsedTime,
		};
		const message = `${context.method} ${route} ${context.statusCode}`;
		const failed = failedRequests.has(request);
		const level = failed ? 'error' : 'info';

		request.log[level](context, message);
		if (failed || (reply.statusCode < 400 && !databaseExcludedRoutes.includes(route) && !isLogPoll(request))) {
			logger[level](message, { source: 'http', userId: request.actorUserId, context, logToConsole: false });
		}
	});
}

function isLogPoll(request: FastifyRequest): boolean {
	if (request.routeOptions.url !== '/api/trpc/:path') {
		return false;
	}
	const params = request.params as { path?: string } | undefined;
	return params?.path?.split(',').includes('log.listLogs') ?? false;
}
