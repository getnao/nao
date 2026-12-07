import {
	type DatabaseContextTableIdentity,
	getWarehouseColumnSecurityTable,
	type WarehouseColumnSecurity,
} from '@nao/shared';
import { readFileSync, statSync } from 'fs';
import { join } from 'path';

import { readProjectFile } from '../utils/project-file';

type ColumnCatalogDocument = {
	version?: unknown;
	schemas?: Record<string, Record<string, Array<{ name?: unknown; type?: unknown }>>>;
};

const COLUMN_CATALOG_CACHE_MAX_ENTRIES = 100;
const COLUMN_SECURITY_TABLE_FILE_PATTERN =
	/^\/?databases\/type=([^/]+)\/database=([^/]+)\/schema=([^/]+)\/table=([^/]+)\/columns\.md$/i;
const columnCatalogCache = new Map<string, { document: ColumnCatalogDocument | null; freshnessSignature: string }>();

export function isColumnSecurityTableFilePath(virtualPath: string): boolean {
	return COLUMN_SECURITY_TABLE_FILE_PATTERN.test(virtualPath);
}

export function renderColumnSecurityTableFile(
	projectFolder: string,
	virtualPath: string,
	warehouseColumnSecurity: WarehouseColumnSecurity,
): string | null | undefined {
	const match = COLUMN_SECURITY_TABLE_FILE_PATTERN.exec(virtualPath);
	if (!match) {
		return undefined;
	}
	const table = {
		databaseType: match[1],
		database: match[2],
		schema: match[3],
		table: match[4],
	};
	const policy = getWarehouseColumnSecurityTable(warehouseColumnSecurity, table);
	if (policy?.access === 'blocked') {
		return null;
	}
	if (policy?.access !== 'restricted') {
		return undefined;
	}
	return renderSafeTableColumns(projectFolder, table, policy.deniedColumns);
}

/** The synced columns.md without the denied columns, or a minimal file rebuilt from the column catalog when it cannot be filtered safely. */
export function renderSafeTableColumns(
	projectFolder: string,
	table: DatabaseContextTableIdentity,
	deniedColumns: readonly string[],
): string | null {
	const catalogColumns = readCatalogColumns(projectFolder, table);
	if (!catalogColumns) {
		return null;
	}
	const columnNames = catalogColumns.map((column) => column.name);
	return (
		filterColumnsFile(readColumnsFile(projectFolder, table), columnNames, deniedColumns) ??
		renderCatalogColumns(table, catalogColumns, deniedColumns)
	);
}

/** Columns recorded by `nao sync` in `.meta/databases/.../columns.json`, or null for projects synced before it existed. */
export function readCatalogColumns(
	projectFolder: string,
	table: DatabaseContextTableIdentity,
): Array<{ name: string; type: string }> | null {
	const catalogPath = join(
		projectFolder,
		'.meta',
		'databases',
		`type=${table.databaseType}`,
		`database=${table.database}`,
		'columns.json',
	);
	const document = getColumnCatalogDocument(catalogPath);
	if (document?.version !== 1) {
		return null;
	}
	const columns = document.schemas?.[table.schema]?.[table.table];
	if (!Array.isArray(columns)) {
		return null;
	}
	return columns.filter(
		(column): column is { name: string; type: string } =>
			typeof column.name === 'string' && typeof column.type === 'string',
	);
}

export function resetColumnCatalogCacheForTesting(): void {
	columnCatalogCache.clear();
}

function readColumnsFile(projectFolder: string, table: DatabaseContextTableIdentity): string | null {
	try {
		return readProjectFile(
			projectFolder,
			join(
				'databases',
				`type=${table.databaseType}`,
				`database=${table.database}`,
				`schema=${table.schema}`,
				`table=${table.table}`,
				'columns.md',
			),
		);
	} catch {
		return null;
	}
}

/**
 * Drops the denied column bullets, with their wrapped lines and nested fields, and every other section naming
 * a denied column. Returns null when the columns do not line up with the catalog or the result would still name
 * a denied column, so callers fall back to the catalog.
 */
function filterColumnsFile(
	source: string | null,
	catalogColumns: readonly string[],
	deniedColumns: readonly string[],
): string | null {
	if (source === null) {
		return null;
	}
	const sections = splitSections(source);
	const columnsIndex = sections.findIndex(([heading]) => isColumnsHeading(heading));
	const columnLines =
		columnsIndex === -1 ? null : removeColumnBullets(sections[columnsIndex], catalogColumns, deniedColumns);
	if (!columnLines) {
		return null;
	}
	const content = sections
		.flatMap((lines, index) => {
			if (index === 0) {
				return lines;
			}
			if (index === columnsIndex) {
				return columnLines;
			}
			return lines.some((line) => mentionsAnyColumn(line, deniedColumns)) ? [] : lines;
		})
		.join('\n');
	return mentionsAnyColumn(content, deniedColumns) ? null : content;
}

function splitSections(source: string): string[][] {
	const sections: string[][] = [[]];
	for (const line of source.split('\n')) {
		if (line.startsWith('## ')) {
			sections.push([]);
		}
		sections[sections.length - 1].push(line);
	}
	return sections;
}

function isColumnsHeading(line: string | undefined): boolean {
	return line !== undefined && /^## Columns \(\d+\)\s*$/.test(line);
}

/**
 * A column only ends at the bullet of the next catalog column, so wrapped descriptions can't end it early.
 * Any other column bullet makes the boundary ambiguous and returns null.
 */
function removeColumnBullets(
	lines: string[],
	catalogColumns: readonly string[],
	deniedColumns: readonly string[],
): string[] | null {
	const kept: string[] = [];
	let nextColumn = 0;
	let isDenied = false;
	for (const line of lines.slice(1)) {
		if (nextColumn < catalogColumns.length && isColumnBullet(line, catalogColumns[nextColumn])) {
			isDenied = deniedColumns.includes(catalogColumns[nextColumn]);
			nextColumn++;
		} else if (catalogColumns.some((column) => isColumnBullet(line, column))) {
			return null;
		}
		if (!isDenied) {
			kept.push(line);
		}
	}
	if (nextColumn !== catalogColumns.length) {
		return null;
	}
	const columnCount = catalogColumns.filter((column) => !deniedColumns.includes(column)).length;
	return [`## Columns (${columnCount})`, ...kept];
}

function isColumnBullet(line: string, column: string): boolean {
	return [column, `\`${column.replaceAll('`', '``')}\``, `"${column.replaceAll('"', '""')}"`].some((name) =>
		line.startsWith(`- ${name} (`),
	);
}

function mentionsAnyColumn(text: string, columns: readonly string[]): boolean {
	return columns.some((column) => mentionsWord(text, column));
}

function mentionsWord(text: string, word: string): boolean {
	for (let index = text.indexOf(word); index !== -1; index = text.indexOf(word, index + 1)) {
		if (!isWordCharacter(text[index - 1]) && !isWordCharacter(text[index + word.length])) {
			return true;
		}
	}
	return false;
}

function isWordCharacter(character: string | undefined): boolean {
	return character !== undefined && /\w/.test(character);
}

function renderCatalogColumns(
	table: DatabaseContextTableIdentity,
	columns: ReadonlyArray<{ name: string; type: string }>,
	deniedColumns: readonly string[],
): string {
	const denied = new Set(deniedColumns);
	const allowed = columns.filter((column) => !denied.has(column.name));
	return [
		`# ${table.table}`,
		'',
		`**Dataset:** \`${table.schema}\``,
		'',
		`## Columns (${allowed.length})`,
		'',
		...allowed.map((column) => `- ${column.name} (${column.type})`),
	].join('\n');
}

function getColumnCatalogDocument(catalogPath: string): ColumnCatalogDocument | null {
	const freshnessSignature = getFileFreshnessSignature(catalogPath);
	const cached = columnCatalogCache.get(catalogPath);
	if (cached?.freshnessSignature === freshnessSignature) {
		return cached.document;
	}
	let document: ColumnCatalogDocument | null = null;
	try {
		document = JSON.parse(readFileSync(catalogPath, 'utf-8')) as ColumnCatalogDocument;
	} catch {
		document = null;
	}
	setBoundedCacheEntry(catalogPath, { document, freshnessSignature });
	return document;
}

function getFileFreshnessSignature(filePath: string): string {
	try {
		const stats = statSync(filePath);
		return `${stats.ino}:${stats.mtimeMs}:${stats.ctimeMs}:${stats.size}`;
	} catch {
		return 'missing';
	}
}

function setBoundedCacheEntry(
	key: string,
	value: { document: ColumnCatalogDocument | null; freshnessSignature: string },
): void {
	columnCatalogCache.delete(key);
	while (columnCatalogCache.size >= COLUMN_CATALOG_CACHE_MAX_ENTRIES) {
		const oldestKey = columnCatalogCache.keys().next().value;
		if (oldestKey === undefined) {
			break;
		}
		columnCatalogCache.delete(oldestKey);
	}
	columnCatalogCache.set(key, value);
}
