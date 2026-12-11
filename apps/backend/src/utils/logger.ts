import type { NewLog } from '../db/abstractSchema';
import * as logQueries from '../queries/log.queries';
import type { LogLevel, LogSource } from '../types/log';
import { redactCredentialedUrls } from './credential-redaction';
import { scheduleTask } from './schedule-task';

const LOG_BATCH_SIZE = 50;
const LOG_FLUSH_INTERVAL_MS = 500;
const MAX_PENDING_LOGS = 2_000;
const MAX_PENDING_PRIORITY_LOGS = 20_000;

let pendingLogs: NewLog[] = [];
let persistingLogCount = 0;
let droppedLogCount = 0;
let flushTimer: ReturnType<typeof setTimeout> | null = null;
let flushChain: Promise<void> = Promise.resolve();

interface LogOptions {
	source: LogSource;
	projectId?: string;
	userId?: string;
	context?: Record<string, unknown>;
	logToConsole?: boolean;
}

/** Extracts structured error info (name, message, stack) from unknown caught values. */
export function serializeError(error: unknown): Record<string, unknown> {
	if (error instanceof Error) {
		return {
			name: error.name,
			message: redactCredentialedUrls(error.message),
			stack: error.stack ? redactCredentialedUrls(error.stack) : error.stack,
		};
	}
	return { value: redactCredentialedUrls(String(error)) };
}

const MAX_CAUSE_DEPTH = 5;

/**
 * Joins an error's message with those of its `cause` chain, so wrapper errors such as
 * Drizzle's "Failed query" or a tRPC INTERNAL_SERVER_ERROR show the underlying driver error.
 */
export function describeError(error: unknown): string {
	const messages: string[] = [];
	let current: unknown = error;
	for (let depth = 0; current !== undefined && current !== null && depth < MAX_CAUSE_DEPTH; depth++) {
		const message = redactCredentialedUrls(getErrorLikeMessage(current));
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

	enqueueLog({
		level,
		message,
		source: opts.source,
		projectId: opts.projectId,
		userId: opts.userId,
		context,
		createdAt: new Date(),
	});
}

/**
 * While the database lags behind by `MAX_PENDING_LOGS`, routine records are dropped so a slow database cannot grow
 * memory. Errors and security signals are kept up to a far higher ceiling, so flooding requests cannot hide them.
 */
function enqueueLog(record: NewLog): void {
	const backlog = pendingLogs.length + persistingLogCount;
	if (backlog >= (isPriorityLog(record) ? MAX_PENDING_PRIORITY_LOGS : MAX_PENDING_LOGS)) {
		droppedLogCount += 1;
		startFlushTimer();
		return;
	}
	pendingLogs.push(record);

	if (pendingLogs.length >= LOG_BATCH_SIZE) {
		clearFlushTimer();
		scheduleFlush();
		return;
	}

	startFlushTimer();
}

/** Also armed by a dropped record, so the warning that counts the drops is written even if traffic stops. */
function startFlushTimer(): void {
	if (flushTimer) {
		return;
	}
	flushTimer = setTimeout(() => {
		flushTimer = null;
		scheduleFlush();
	}, LOG_FLUSH_INTERVAL_MS);
	flushTimer.unref?.();
}

function clearFlushTimer(): void {
	if (flushTimer) {
		clearTimeout(flushTimer);
		flushTimer = null;
	}
}

function isPriorityLog(record: NewLog): boolean {
	return record.level === 'error' || record.source === 'security';
}

function takePendingBatch(): NewLog[] {
	if (!hasPendingLogs()) {
		return [];
	}
	const batch = pendingLogs;
	pendingLogs = [];
	if (droppedLogCount > 0) {
		batch.push(createDroppedLogsWarning(droppedLogCount));
		droppedLogCount = 0;
	}
	persistingLogCount += batch.length;
	return batch;
}

function hasPendingLogs(): boolean {
	return pendingLogs.length > 0 || droppedLogCount > 0;
}

function createDroppedLogsWarning(count: number): NewLog {
	const message = `Dropped ${count} log records while the database was behind.`;
	console.warn(`[WARN] [system] ${message}`);
	return { level: 'warn', message, source: 'system', createdAt: new Date() };
}

function scheduleFlush(): void {
	const batch = takePendingBatch();
	if (batch.length === 0) {
		return;
	}
	scheduleTask(() => enqueuePersistBatch(batch));
}

/** `persistingLogCount` already counts the batch since it left `pendingLogs`. */
function enqueuePersistBatch(batch: NewLog[]): Promise<void> {
	const next = flushChain
		.then(() => persistLogBatch(batch))
		.finally(() => {
			persistingLogCount -= batch.length;
		});
	flushChain = next.catch(() => {});
	return next;
}

/** Falls back to one insert per record so a single rejected row does not drop the rest of its batch. */
async function persistLogBatch(batch: NewLog[]): Promise<void> {
	try {
		await logQueries.insertLogs(batch);
	} catch {
		for (const record of batch) {
			await insertLogSafely(record);
		}
	}
}

async function insertLogSafely(record: NewLog): Promise<void> {
	try {
		await logQueries.insertLog(record);
	} catch (error) {
		console.error('[logger] insert failed:', error);
	}
}

/** Flushes all buffered database log records and waits for any in-flight batch write to settle. */
export async function flushLogs(): Promise<void> {
	clearFlushTimer();
	while (hasPendingLogs()) {
		const batch = takePendingBatch();
		try {
			await enqueuePersistBatch(batch);
		} catch (err) {
			console.error('[logger] flush failed:', err);
		}
	}
	await flushChain;
}

export const logger = {
	error: (message: string, opts: LogOptions) => writeLog('error', message, opts),
	warn: (message: string, opts: LogOptions) => writeLog('warn', message, opts),
	info: (message: string, opts: LogOptions) => writeLog('info', message, opts),
	debug: (message: string, opts: LogOptions) => writeLog('debug', message, opts),
};
