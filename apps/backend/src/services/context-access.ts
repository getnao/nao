import {
	type DatabaseContextAccess,
	getWarehouseColumnSecurityTable,
	isDatabaseContextTableGranted,
	type WarehouseColumnSecurity,
} from '@nao/shared';

import type { DatabaseObject } from '../agents/user-rules';

export interface WarehouseTableIdentity {
	databaseType: string;
	database: string;
	schema: string;
	table: string;
}

export interface DatabaseTableCatalog {
	syncState: 'missing' | 'ready';
	objects: WarehouseTableIdentity[];
}

export type WarehouseTableAccess =
	| { enforced: false }
	| {
			enforced: true;
			strict: boolean;
			tables: WarehouseTableIdentity[];
	  };

interface TableAccessIndex {
	length: number;
	hasAny: boolean;
	types: Set<string>;
	typeDbs: Set<string>;
	typeDbSchemas: Set<string>;
	tables: Set<string>;
}

const tableAccessIndexCache = new WeakMap<WarehouseTableIdentity[], TableAccessIndex>();

export function expandDatabaseAccess(
	access: DatabaseContextAccess,
	catalog: DatabaseTableCatalog,
): WarehouseTableAccess {
	if (catalog.syncState === 'missing') {
		return { enforced: true, strict: access.strict, tables: [] };
	}
	if (access.mode === 'all' && !access.strict) {
		return { enforced: false };
	}

	const tables = catalog.objects.filter((object) => isDatabaseContextTableGranted(access, object));
	return { enforced: true, strict: access.strict, tables: deduplicateAndSortTables(tables) };
}

export function isDatabaseObjectAllowed(access: WarehouseTableAccess, object: DatabaseObject): boolean {
	return isWarehouseTableAllowed(access, {
		databaseType: object.type,
		database: object.database,
		schema: object.schema,
		table: object.table,
	});
}

export function isWarehouseTableAllowed(access: WarehouseTableAccess, table: WarehouseTableIdentity): boolean {
	if (!access.enforced) {
		return true;
	}
	const index = getTableAccessIndex(access.tables);
	return index.tables.has(`${table.databaseType.toLowerCase()}\0${table.database}\0${table.schema}\0${table.table}`);
}

export function isContextPathAllowed(access: WarehouseTableAccess, contextPath: string): boolean {
	if (!access.enforced) {
		return true;
	}

	const identity = parseDatabaseContextPath(contextPath);
	if (identity === undefined) {
		return true;
	}
	if (identity === null) {
		return false;
	}

	const index = getTableAccessIndex(access.tables);
	if (identity.databaseType === undefined) {
		return index.hasAny;
	}
	if (identity.database === undefined) {
		return index.types.has(identity.databaseType);
	}
	if (identity.schema === undefined) {
		return index.typeDbs.has(`${identity.databaseType}\0${identity.database}`);
	}
	if (identity.table === undefined) {
		return index.typeDbSchemas.has(`${identity.databaseType}\0${identity.database}\0${identity.schema}`);
	}
	return index.tables.has(`${identity.databaseType}\0${identity.database}\0${identity.schema}\0${identity.table}`);
}

/** Snowflake semantic views sit next to the table folders: `nao sync` generates them, so they are not misplaced. */
export function isMisplacedDatabaseContextPath(contextPath: string): boolean {
	return parseDatabaseContextPath(contextPath) === null && !contextPath.includes('/semantic_view=');
}

export function assertContextPathAllowed(access: WarehouseTableAccess | undefined, contextPath: string): void {
	if (!access) {
		throw new Error('Warehouse table access was not resolved for this request.');
	}
	if (!isContextPathAllowed(access, contextPath)) {
		throw new Error(`Access denied: ${contextPath}`);
	}
}

export function assertWarehouseTableAccess(access: WarehouseTableAccess | undefined): WarehouseTableAccess {
	if (!access) {
		throw new Error('Warehouse table access was not resolved for this request.');
	}
	return access;
}

export function getColumnSecurityContextAccess(
	security: WarehouseColumnSecurity,
	contextPath: string,
): 'full' | 'restricted' | 'blocked' | undefined {
	const identity = parseDatabaseContextPath(contextPath);
	if (
		!identity ||
		identity.databaseType === undefined ||
		identity.database === undefined ||
		identity.schema === undefined ||
		identity.table === undefined
	) {
		return undefined;
	}
	return getWarehouseColumnSecurityTable(security, {
		databaseType: identity.databaseType,
		database: identity.database,
		schema: identity.schema,
		table: identity.table,
	})?.access;
}

function getTableAccessIndex(tables: WarehouseTableIdentity[]): TableAccessIndex {
	const cached = tableAccessIndexCache.get(tables);
	if (cached && cached.length === tables.length) {
		return cached;
	}
	const types = new Set<string>();
	const typeDbs = new Set<string>();
	const typeDbSchemas = new Set<string>();
	const exactTables = new Set<string>();
	for (const table of tables) {
		const type = table.databaseType;
		const typeDb = `${type}\0${table.database}`;
		const typeDbSchema = `${typeDb}\0${table.schema}`;
		types.add(type);
		typeDbs.add(typeDb);
		typeDbSchemas.add(typeDbSchema);
		exactTables.add(`${typeDbSchema}\0${table.table}`);
	}
	const index: TableAccessIndex = {
		length: tables.length,
		hasAny: tables.length > 0,
		types,
		typeDbs,
		typeDbSchemas,
		tables: exactTables,
	};
	tableAccessIndexCache.set(tables, index);
	return index;
}

function deduplicateAndSortTables(tables: WarehouseTableIdentity[]): WarehouseTableIdentity[] {
	const unique = new Map<string, WarehouseTableIdentity>();
	for (const table of tables) {
		const normalized = { ...table, databaseType: table.databaseType.toLowerCase() };
		unique.set(tableKey(normalized), normalized);
	}
	return [...unique.values()].sort(compareTables);
}

function tableKey(table: WarehouseTableIdentity): string {
	return [table.databaseType, table.database, table.schema, table.table].join('\0');
}

function compareTables(left: WarehouseTableIdentity, right: WarehouseTableIdentity): number {
	return (
		left.databaseType.localeCompare(right.databaseType) ||
		left.database.localeCompare(right.database) ||
		left.schema.localeCompare(right.schema) ||
		left.table.localeCompare(right.table)
	);
}

function parseDatabaseContextPath(contextPath: string): Partial<WarehouseTableIdentity> | null | undefined {
	const parts = contextPath.replaceAll('\\', '/').split('/').filter(Boolean);
	if (parts[0] !== 'databases') {
		return undefined;
	}

	const databaseParts = parts.slice(1);
	const identity: Partial<WarehouseTableIdentity> = {};
	const expected = [
		['type=', 'databaseType'],
		['database=', 'database'],
		['schema=', 'schema'],
		['table=', 'table'],
	] as const;

	for (let index = 0; index < databaseParts.length && index < expected.length; index++) {
		const [prefix, key] = expected[index];
		if (!databaseParts[index].startsWith(prefix)) {
			return null;
		}
		const value = databaseParts[index].slice(prefix.length);
		if (!value) {
			return null;
		}
		identity[key] = key === 'databaseType' ? value.toLowerCase() : value;
	}

	return identity;
}
