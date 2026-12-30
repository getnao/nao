import * as logQueries from '../queries/log.queries';
import type { LogLevel, LogSource } from '../types/log';
import { redactSecrets } from './credential-redaction';
import { scheduleTask } from './schedule-task';

interface LogOptions {
	source: LogSource;
	projectId?: string;
	userId?: string;
	context?: Record<string, unknown>;
	logToConsole?: boolean;
}

const MAX_CAUSE_DEPTH = 5;

/** Extracts structured error info from unknown caught values. */
export function serializeError(error: unknown): Record<string, unknown> {
	return serializeErrorDetails(error, MAX_CAUSE_DEPTH);
}

function serializeErrorDetails(error: unknown, remainingDepth: number): Record<string, unknown> {
	if (error instanceof Error) {
		const details: Record<string, unknown> = {
			name: error.name,
			message: redactSecrets(error.message),
			stack: error.stack ? redactSecrets(error.stack) : error.stack,
		};
		if (remainingDepth > 0) {
			if (error.cause !== undefined) {
				details.cause = serializeErrorDetails(error.cause, remainingDepth - 1);
			}
			if (error instanceof AggregateError) {
				details.errors = error.errors.map((entry: unknown) => serializeErrorDetails(entry, remainingDepth - 1));
			}
		}
		return details;
	}
	return { value: redactSecrets(String(error)) };
}

/**
 * Joins an error's message with those of its `cause` chain, so wrapper errors such as
 * Drizzle's "Failed query" or a tRPC INTERNAL_SERVER_ERROR show the underlying driver error.
 */
export function describeError(error: unknown): string {
	const messages: string[] = [];
	let current: unknown = error;
	for (let depth = 0; current !== undefined && current !== null && depth < MAX_CAUSE_DEPTH; depth++) {
		const message = redactSecrets(getErrorLikeMessage(current));
		if (!messages.includes(message)) {
			messages.push(message);
		}
		current = typeof current === 'object' ? (current as { cause?: unknown }).cause : undefined;
	}
	return messages.join(' | caused by: ');
}

function getErrorLikeMessage(value: unknown): string {
	if (value instanceof Error) {
		return value.message;
	}
	const message = typeof value === 'object' && value !== null ? (value as { message?: unknown }).message : undefined;
	return typeof message === 'string' ? message : String(value);
}

export const SENSITIVE_CONTEXT_KEYS = ['password', 'token', 'secret', 'authorization', 'cookie', 'apikey', 'api_key'];
export const REDACTED_CONTEXT_VALUE = '[REDACTED]';
const SENSITIVE_KEYS = new Set(SENSITIVE_CONTEXT_KEYS);

export function redactContext(ctx: Record<string, unknown>): Record<string, unknown> {
	const redacted: Record<string, unknown> = {};
	for (const [key, value] of Object.entries(ctx)) {
		if (SENSITIVE_KEYS.has(key.toLowerCase())) {
			redacted[key] = REDACTED_CONTEXT_VALUE;
		} else {
			redacted[key] = value;
		}
	}
	return redacted;
}

function writeLog(level: LogLevel, message: string, opts: LogOptions): void {
	if (opts.logToConsole !== false) {
		const prefix = `[${level.toUpperCase()}] [${opts.source}]`;
		const consoleFn = level === 'error' ? console.error : level === 'warn' ? console.warn : console.log;
		consoleFn(`${prefix} ${message}`);
	}

	const context = opts.context ? redactContext(opts.context) : undefined;

	scheduleTask(() =>
		logQueries.insertLog({
			level,
			message,
			source: opts.source,
			projectId: opts.projectId,
			userId: opts.userId,
			context,
		}),
	);
}

export const logger = {
	error: (message: string, opts: LogOptions) => writeLog('error', message, opts),
	warn: (message: string, opts: LogOptions) => writeLog('warn', message, opts),
	info: (message: string, opts: LogOptions) => writeLog('info', message, opts),
	debug: (message: string, opts: LogOptions) => writeLog('debug', message, opts),
};
