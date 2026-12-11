import type { TRPCError } from '@trpc/server';
import { getHTTPStatusCodeFromError } from '@trpc/server/http';
import type { FastifyInstance, FastifyRequest } from 'fastify';

import { logger } from '../utils/logger';

export interface RecordedTrpcError {
	code: TRPCError['code'];
	httpStatus: number;
	error: TRPCError;
}

declare module 'fastify' {
	interface FastifyRequest {
		trpcErrors?: RecordedTrpcError[];
	}
}

export const requestLoggingOptions = { disableRequestLogging: true, requestIdHeader: false } as const;

export function registerRequestLogging(app: FastifyInstance, databaseExcludedRoutes: readonly string[]): void {
	const failedRequests = new WeakSet<FastifyRequest>();

	app.addHook('onError', async (request) => {
		failedRequests.add(request);
	});

	app.addHook('onResponse', async (request, reply) => {
		const route = request.routeOptions.url ?? 'unmatched';
		const trpcErrors = request.trpcErrors;
		const trpcErrorCodes = getTrpcErrorCodes(trpcErrors);
		const statusCode = resolveRequestStatusCode(reply.statusCode, trpcErrors);
		const context = {
			method: request.method,
			route,
			requestId: request.id,
			statusCode,
			elapsed: reply.elapsedTime,
			...(trpcErrorCodes.length > 0 && { trpcErrorCodes }),
		};
		const message = `${context.method} ${route} ${statusCode}`;
		const failed = failedRequests.has(request);
		const level = failed || trpcErrorCodes.length > 0 ? 'error' : 'info';

		request.log[level](context, message);
		if (failed || (statusCode < 400 && !databaseExcludedRoutes.includes(route) && !isLogPoll(request))) {
			logger[level](message, { source: 'http', userId: request.actorUserId, context, logToConsole: false });
		}
	});
}

/**
 * Attaches a tRPC procedure failure to its Fastify request so logging and tracing still see the
 * real status code when `httpBatchStreamLink` has already flushed HTTP 200 headers.
 */
export function recordTrpcRequestError(request: FastifyRequest, error: TRPCError): void {
	const entry: RecordedTrpcError = {
		code: error.code,
		httpStatus: getHTTPStatusCodeFromError(error),
		error,
	};
	if (request.trpcErrors) {
		request.trpcErrors.push(entry);
	} else {
		request.trpcErrors = [entry];
	}
}

export function resolveRequestStatusCode(
	replyStatusCode: number,
	trpcErrors: readonly RecordedTrpcError[] | undefined,
): number {
	if (replyStatusCode >= 400 || !trpcErrors?.length) {
		return replyStatusCode;
	}
	return Math.max(...trpcErrors.map((entry) => entry.httpStatus));
}

export function getTrpcErrorCodes(trpcErrors: readonly RecordedTrpcError[] | undefined): string[] {
	if (!trpcErrors?.length) {
		return [];
	}
	return [...new Set(trpcErrors.map((entry) => entry.code))];
}

function isLogPoll(request: FastifyRequest): boolean {
	if (request.routeOptions.url !== '/api/trpc/:path') {
		return false;
	}
	const params = request.params as { path?: string } | undefined;
	return params?.path?.split(',').includes('log.listLogs') ?? false;
}
