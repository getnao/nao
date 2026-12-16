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

export function formatLogsAsText(entries: ExportableLogEntry[], filters: LogExportFilters, exportedAt: Date): string {
	const header = [
		`nao server logs exported at ${exportedAt.toISOString()}`,
		`Range: ${filters.from?.toISOString() ?? 'beginning'} to ${filters.to?.toISOString() ?? 'now'}`,
		`Level: ${filters.level ?? 'all'}`,
		`Source: ${filters.source ?? 'all'}`,
		`Entries: ${entries.length}`,
	];
	return [...header, '', ...entries.map(formatLogEntry)].join('\n') + '\n';
}

export function buildLogsFilename(exportedAt: Date): string {
	return `nao-logs-${exportedAt.toISOString().replace(/[:.]/g, '-')}.txt`;
}

function formatLogEntry(entry: ExportableLogEntry): string {
	const line = `${new Date(entry.createdAt).toISOString()} [${entry.level.toUpperCase()}] [${entry.source}] ${entry.message}`;
	if (!entry.context || !Object.keys(entry.context).length) {
		return line;
	}
	const context = JSON.stringify(entry.context, null, 2).replace(/^/gm, '    ');
	return `${line}\n${context}`;
}
