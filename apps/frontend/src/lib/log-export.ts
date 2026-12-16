import type { LogLevel, LogSource } from '@nao/backend/log';

export type ExportableLogEntry = {
	level: LogLevel;
	source: LogSource;
	message: string;
	context?: Record<string, unknown> | null;
	createdAt: string | Date;
};

export type LogExportFilters = {
	level?: LogLevel;
	source?: LogSource;
	from?: Date;
	to?: Date;
};

export type LogExport = {
	logs: ExportableLogEntry[];
	isTruncated: boolean;
};

const CONTINUATION_INDENT = '    ';

export function formatLogsAsText(
	{ logs, isTruncated }: LogExport,
	filters: LogExportFilters,
	exportedAt: Date,
): string {
	const header = [
		`nao server logs exported at ${exportedAt.toISOString()}`,
		`Range: ${filters.from?.toISOString() ?? 'beginning'} to ${filters.to?.toISOString() ?? 'now'}`,
		`Level: ${filters.level ?? 'all'}`,
		`Source: ${filters.source ?? 'all'}`,
		`Entries: ${logs.length}`,
	];
	if (isTruncated && logs[0]) {
		header.push(
			`Truncated: only the newest ${logs.length} entries are included, older ones before ${toIsoString(logs[0].createdAt)} were omitted. Narrow the range to export them.`,
		);
	}
	return [...header, '', ...logs.map(formatLogEntry)].join('\n') + '\n';
}

export function buildLogsFilename(exportedAt: Date): string {
	return `nao-logs-${exportedAt.toISOString().replace(/[:.]/g, '-')}.txt`;
}

function formatLogEntry(entry: ExportableLogEntry): string {
	const line = indentContinuationLines(
		`${toIsoString(entry.createdAt)} [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`,
	);
	if (!entry.context || !Object.keys(entry.context).length) {
		return line;
	}
	const context = CONTINUATION_INDENT + indentContinuationLines(JSON.stringify(entry.context, null, 2));
	return `${line}\n${context}`;
}

function indentContinuationLines(text: string): string {
	return text.replace(/\r?\n/g, `\n${CONTINUATION_INDENT}`);
}

function toIsoString(date: string | Date): string {
	return new Date(date).toISOString();
}
