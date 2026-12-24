import { mkdirSync, rmSync, writeFileSync } from 'fs';
import { join } from 'path';
import { afterEach, describe, expect, it } from 'vitest';

import {
	renderColumnSecurityTableFile,
	resetColumnCatalogCacheForTesting,
} from '../../src/services/column-security-context.service';

const temporaryFolders: string[] = [];

afterEach(() => {
	resetColumnCatalogCacheForTesting();
	for (const folder of temporaryFolders.splice(0)) {
		rmSync(folder, { recursive: true, force: true });
	}
});

describe('column security context', () => {
	it('synthesizes columns without denied names or values', () => {
		const projectFolder = createProjectFolder();
		const content = renderColumnSecurityTableFile(
			projectFolder,
			'/databases/type=duckdb/database=analytics/schema=main/table=orders/columns.md',
			{
				enforced: true,
				tables: [
					{
						databaseType: 'duckdb',
						database: 'analytics',
						schema: 'main',
						table: 'orders',
						restrictedColumns: ['cost'],
						access: 'restricted',
						deniedColumns: ['cost'],
					},
				],
			},
		);

		expect(content).toContain('- id (INTEGER)');
		expect(content).not.toContain('cost');
		expect(content).not.toContain('sensitive description');
	});

	it('keeps the synced columns.md and only removes what names a denied column', () => {
		const projectFolder = createProjectFolder();
		writeCatalog(projectFolder, [
			{ name: 'id', type: 'INTEGER' },
			{ name: 'cost', type: 'DECIMAL' },
			{ name: 'region', type: 'VARCHAR' },
		]);
		const tableFolder = join(projectFolder, 'databases/type=duckdb/database=analytics/schema=main/table=orders');
		mkdirSync(tableFolder, { recursive: true });
		writeFileSync(
			join(tableFolder, 'columns.md'),
			[
				'# orders',
				'',
				'**Dataset:** `main`',
				'',
				'## Description',
				'',
				'One row per order.',
				'',
				'## Columns (3)',
				'',
				'- id (INTEGER, "Order identifier")',
				'- cost (DECIMAL, "Internal cost, including supplier rebates. Examples:',
				'- Example value: 12345")',
				'- region (VARCHAR, "Sales region")',
				'',
				'## Partition columns',
				'',
				'- cost',
				'',
			].join('\n'),
		);

		const content = renderColumnSecurityTableFile(
			projectFolder,
			'/databases/type=duckdb/database=analytics/schema=main/table=orders/columns.md',
			{
				enforced: true,
				tables: [
					{
						databaseType: 'duckdb',
						database: 'analytics',
						schema: 'main',
						table: 'orders',
						restrictedColumns: ['cost'],
						access: 'restricted',
						deniedColumns: ['cost'],
					},
				],
			},
		);

		expect(content).toContain('One row per order.');
		expect(content).toContain('## Columns (2)');
		expect(content).toContain('- region (VARCHAR, "Sales region")');
		expect(content).not.toContain('cost');
		expect(content).not.toContain('rebates');
		expect(content).not.toContain('12345');
	});

	it('falls back to the catalog when a denied description imitates the next column bullet', () => {
		const projectFolder = createProjectFolder();
		writeCatalog(projectFolder, [
			{ name: 'id', type: 'INTEGER' },
			{ name: 'cost', type: 'DECIMAL' },
			{ name: 'region', type: 'VARCHAR' },
		]);
		const tableFolder = join(projectFolder, 'databases/type=duckdb/database=analytics/schema=main/table=orders');
		mkdirSync(tableFolder, { recursive: true });
		writeFileSync(
			join(tableFolder, 'columns.md'),
			[
				'## Columns (3)',
				'',
				'- id (INTEGER)',
				'- cost (DECIMAL, "Examples:',
				'- region (EU)',
				'- Example value: 12345")',
				'- region (VARCHAR, "Sales region")',
			].join('\n'),
		);

		const content = renderColumnSecurityTableFile(
			projectFolder,
			'/databases/type=duckdb/database=analytics/schema=main/table=orders/columns.md',
			{
				enforced: true,
				tables: [
					{
						databaseType: 'duckdb',
						database: 'analytics',
						schema: 'main',
						table: 'orders',
						restrictedColumns: ['cost'],
						access: 'restricted',
						deniedColumns: ['cost'],
					},
				],
			},
		);

		expect(content).toContain('- region (VARCHAR)');
		expect(content).not.toContain('12345');
	});

	it('refreshes cached catalogs when their freshness signature changes', () => {
		const projectFolder = createProjectFolder();
		const virtualPath = '/databases/type=duckdb/database=analytics/schema=main/table=orders/columns.md';
		const security = {
			enforced: true as const,
			tables: [
				{
					databaseType: 'duckdb',
					database: 'analytics',
					schema: 'main',
					table: 'orders',
					restrictedColumns: ['cost'],
					access: 'restricted' as const,
					deniedColumns: ['cost'],
				},
			],
		};

		expect(renderColumnSecurityTableFile(projectFolder, virtualPath, security)).not.toContain('region');
		writeCatalog(projectFolder, [
			{ name: 'id', type: 'INTEGER' },
			{ name: 'cost', type: 'DECIMAL' },
			{ name: 'region', type: 'VARCHAR' },
		]);

		expect(renderColumnSecurityTableFile(projectFolder, virtualPath, security)).toContain('- region (VARCHAR)');
	});

	it('fails closed when the structured catalog is missing', () => {
		expect(
			renderColumnSecurityTableFile(
				'/missing',
				'/databases/type=duckdb/database=analytics/schema=main/table=orders/columns.md',
				{
					enforced: true,
					tables: [
						{
							databaseType: 'duckdb',
							database: 'analytics',
							schema: 'main',
							table: 'orders',
							restrictedColumns: ['cost'],
							access: 'restricted',
							deniedColumns: ['cost'],
						},
					],
				},
			),
		).toBeNull();
	});
});

function createProjectFolder(): string {
	const projectFolder = join(process.cwd(), `.tmp-column-security-context-${crypto.randomUUID()}`);
	temporaryFolders.push(projectFolder);
	const catalogFolder = join(projectFolder, '.meta/databases/type=duckdb/database=analytics');
	mkdirSync(catalogFolder, { recursive: true });
	writeCatalog(projectFolder, [
		{ name: 'id', type: 'INTEGER' },
		{ name: 'cost', type: 'DECIMAL', description: 'sensitive description' },
	]);
	return projectFolder;
}

function writeCatalog(projectFolder: string, columns: Array<Record<string, string>>): void {
	writeFileSync(
		join(projectFolder, '.meta/databases/type=duckdb/database=analytics/columns.json'),
		JSON.stringify({
			version: 1,
			schemas: {
				main: {
					orders: columns,
				},
			},
		}),
	);
}
