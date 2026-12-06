import { useMemo, useState } from 'react';
import { ChevronRight, Columns3, Play, Search, Table2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { SqlCatalogTable } from '@/lib/sql-autocomplete';

import { DatabaseIcon } from '@/components/ui/database-icon';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { quoteIdentifier, qualifiedTableName } from '@/lib/sql-autocomplete';
import { cn } from '@/lib/utils';

const MAX_SHOWN_TABLES = 300;
const AUTO_EXPANDED_SCHEMAS = 3;

interface SqlTableTreeProps {
	tables: SqlCatalogTable[];
	onInsert: (text: string) => void;
	onPreview: (table: SqlCatalogTable) => void;
}

/** The tables the member can query, by database and schema. Clicking a name writes it at the cursor. */
export function SqlTableTree({ tables, onInsert, onPreview }: SqlTableTreeProps) {
	const [search, setSearch] = useState('');
	const [toggled, setToggled] = useState<ReadonlySet<string>>(new Set());
	const matching = useMemo(() => filterTables(tables, search), [tables, search]);
	const schemas = useMemo(() => groupBySchema(matching.slice(0, MAX_SHOWN_TABLES)), [matching]);
	const hasManyDatabases = new Set(schemas.map((schema) => schema.databaseKey)).size > 1;
	const areSchemasOpen = search !== '' || schemas.length <= AUTO_EXPANDED_SCHEMAS;

	const isOpen = (key: string, isOpenByDefault: boolean) => toggled.has(key) !== isOpenByDefault;
	const toggle = (key: string) => {
		setToggled((previous) => {
			const next = new Set(previous);
			if (!next.delete(key)) {
				next.add(key);
			}
			return next;
		});
	};

	return (
		<div className='flex h-full min-h-0 flex-col'>
			<label className='flex shrink-0 items-center gap-2 border-b px-3 py-2 text-muted-foreground'>
				<Search className='size-3.5 shrink-0' />
				<input
					value={search}
					onChange={(event) => setSearch(event.target.value)}
					placeholder='Search tables and columns'
					className='min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground'
				/>
			</label>
			<div className='min-h-0 flex-1 overflow-y-auto py-1 text-sm'>
				{schemas.map((schema) => (
					<TreeNode
						key={schema.key}
						depth={0}
						icon={<DatabaseIcon dialect={schema.databaseType} className='size-3.5 shrink-0' />}
						label={hasManyDatabases ? `${schema.database}.${schema.name}` : schema.name}
						count={schema.tables.length}
						isOpen={isOpen(schema.key, areSchemasOpen)}
						onToggle={() => toggle(schema.key)}
					>
						{schema.tables.map((table) => (
							<TableNode
								key={table.table}
								table={table}
								isOpen={isOpen(`${schema.key}/${table.table}`, false)}
								onToggle={() => toggle(`${schema.key}/${table.table}`)}
								onInsert={onInsert}
								onPreview={onPreview}
							/>
						))}
					</TreeNode>
				))}
				{matching.length === 0 && (
					<p className='px-3 py-6 text-center text-xs text-muted-foreground'>
						{tables.length === 0 ? 'No table is available to you in this project.' : 'No table matches.'}
					</p>
				)}
				{matching.length > MAX_SHOWN_TABLES && (
					<p className='px-3 py-2 text-xs text-muted-foreground'>
						Showing {MAX_SHOWN_TABLES} of {matching.length} tables. Search to narrow the list.
					</p>
				)}
			</div>
		</div>
	);
}

function TableNode({
	table,
	isOpen,
	onToggle,
	onInsert,
	onPreview,
}: {
	table: SqlCatalogTable;
	isOpen: boolean;
	onToggle: () => void;
	onInsert: (text: string) => void;
	onPreview: (table: SqlCatalogTable) => void;
}) {
	return (
		<TreeNode
			depth={1}
			icon={<Table2 className='size-3.5 shrink-0 text-muted-foreground' />}
			label={table.table}
			isOpen={isOpen}
			onToggle={onToggle}
			onInsert={() => onInsert(qualifiedTableName(table))}
			action={
				<SimpleTooltip content='Preview 100 rows'>
					<button
						type='button'
						aria-label={`Preview ${table.table}`}
						className='rounded p-0.5 text-muted-foreground opacity-0 hover:bg-accent hover:text-foreground focus-visible:opacity-100 group-hover/node:opacity-100'
						onClick={() => onPreview(table)}
					>
						<Play className='size-3' />
					</button>
				</SimpleTooltip>
			}
		>
			{table.columns.map((column) => (
				<button
					key={column}
					type='button'
					className='flex w-full items-center gap-2 py-0.5 pr-2 pl-12 text-left text-xs text-muted-foreground hover:bg-accent hover:text-foreground'
					onClick={() => onInsert(quoteIdentifier(column, table.databaseType))}
				>
					<Columns3 className='size-3 shrink-0' />
					<span className='truncate font-mono'>{column}</span>
				</button>
			))}
		</TreeNode>
	);
}

function TreeNode({
	depth,
	icon,
	label,
	count,
	isOpen,
	onToggle,
	onInsert,
	action,
	children,
}: {
	depth: number;
	icon: ReactNode;
	label: string;
	count?: number;
	isOpen: boolean;
	onToggle: () => void;
	onInsert?: () => void;
	action?: ReactNode;
	children: ReactNode;
}) {
	return (
		<div>
			<div
				className='group/node flex items-center gap-1 pr-2 hover:bg-accent'
				style={{ paddingLeft: 8 + depth * 14 }}
			>
				<button
					type='button'
					aria-expanded={isOpen}
					aria-label={`${isOpen ? 'Collapse' : 'Expand'} ${label}`}
					className='rounded p-0.5 text-muted-foreground hover:text-foreground'
					onClick={onToggle}
				>
					<ChevronRight className={cn('size-3.5 transition-transform', isOpen && 'rotate-90')} />
				</button>
				<button
					type='button'
					className='flex min-w-0 flex-1 items-center gap-2 py-1 text-left'
					onClick={onInsert ?? onToggle}
				>
					{icon}
					<span className='truncate'>{label}</span>
					{count !== undefined && <span className='text-xs text-muted-foreground'>{count}</span>}
				</button>
				{action}
			</div>
			{isOpen && children}
		</div>
	);
}

interface SchemaGroup {
	key: string;
	databaseKey: string;
	databaseType: string;
	database: string;
	name: string;
	tables: SqlCatalogTable[];
}

function groupBySchema(tables: SqlCatalogTable[]): SchemaGroup[] {
	const schemas = new Map<string, SchemaGroup>();
	for (const table of tables) {
		const databaseKey = `${table.databaseType}/${table.database}`;
		const key = `${databaseKey}/${table.schema}`;
		const schema = schemas.get(key) ?? {
			key,
			databaseKey,
			databaseType: table.databaseType,
			database: table.database,
			name: table.schema,
			tables: [],
		};
		schema.tables.push(table);
		schemas.set(key, schema);
	}
	return [...schemas.values()];
}

/** A table matches on its own name, or on the name of one of its columns. */
function filterTables(tables: SqlCatalogTable[], search: string): SqlCatalogTable[] {
	const needle = search.trim().toLowerCase();
	if (!needle) {
		return tables;
	}
	return tables.filter(
		(table) =>
			`${table.schema}.${table.table}`.toLowerCase().includes(needle) ||
			table.columns.some((column) => column.toLowerCase().includes(needle)),
	);
}
