import { useMemo, useRef } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { AlignLeft, Loader2, Play, Sparkles } from 'lucide-react';
import type { editor } from 'monaco-editor';
import type { SqlCatalogTable } from '@/lib/sql-autocomplete';

import { SQL_ASSIST_ACTION_ID, SqlCodeEditor } from '@/components/sql-editor/sql-code-editor';
import { SqlTableTree } from '@/components/sql-editor/sql-table-tree';
import { TableDisplay } from '@/components/tool-calls/display-table';
import { Button } from '@/components/ui/button';
import { DatabaseIcon } from '@/components/ui/database-icon';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '@/components/ui/resizable';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { useSqlAssist, useSqlEditorCatalog } from '@/hooks/use-sql-assist';
import { createLocalStorage } from '@/lib/local-storage';
import { isMac } from '@/lib/platform';
import { findStatementAt, qualifiedTableName } from '@/lib/sql-autocomplete';
import { formatSQL } from '@/lib/sql-formatter';
import { trpc } from '@/main';

const PREVIEW_ROWS = 100;
const ROWS_PER_PAGE = 100;
const MOD_KEY = isMac ? '⌘' : 'Ctrl+';
const TOP_CLAUSE_DIALECTS = new Set(['mssql', 'fabric']);

interface SqlDraft {
	sql: string;
	databaseId?: string;
}

/** The SQL editor page: the tables the member can read, an editor on the selected connection and the result of the last run. */
export function SqlWorkbench() {
	const catalog = useSqlEditorCatalog();
	const run = useMutation(trpc.sql.runEditorQuery.mutationOptions());
	const [draft, setDraft] = useLocalStorage(useDraftStorage());
	const editorRef = useRef<editor.IStandaloneCodeEditor | null>(null);

	const databases = catalog.data?.databases ?? [];
	const database = databases.find((candidate) => candidate.id === draft.databaseId) ?? databases[0];
	const databaseId = database?.id;
	const assist = useSqlAssist(databaseId);

	const runSql = (sql: string) => {
		if (sql.trim()) {
			run.mutate({ sql, databaseId });
		}
	};

	const runAtCursor = () => {
		const instance = editorRef.current;
		const model = instance?.getModel();
		const selection = instance?.getSelection();
		if (!model || !selection) {
			return;
		}
		const cursor = model.getOffsetAt(selection.getStartPosition());
		runSql(selection.isEmpty() ? findStatementAt(model.getValue(), cursor).text : model.getValueInRange(selection));
	};

	const insertAtCursor = (text: string) => {
		const instance = editorRef.current;
		const selection = instance?.getSelection();
		if (instance && selection) {
			instance.executeEdits('sql-table-tree', [{ range: selection, text, forceMoveMarkers: true }]);
			instance.focus();
		}
	};

	return (
		<ResizablePanelGroup orientation='horizontal' className='min-h-0 flex-1'>
			<ResizablePanel id='tables' defaultSize='22%' minSize={180} className='bg-sidebar/40'>
				<SqlTableTree
					tables={catalog.data?.tables ?? []}
					onInsert={insertAtCursor}
					onPreview={(table) => runSql(previewQuery(table))}
				/>
			</ResizablePanel>
			<ResizableSeparator />
			<ResizablePanel id='query' minSize={320}>
				<div className='flex h-full min-h-0 flex-col bg-background'>
					<div className='flex shrink-0 items-center gap-2 border-b px-3 py-2'>
						{databases.length > 1 && (
							<Select
								value={databaseId}
								onValueChange={(next) => setDraft((previous) => ({ ...previous, databaseId: next }))}
							>
								<SelectTrigger className='gap-2' aria-label='Connection'>
									<SelectValue />
								</SelectTrigger>
								<SelectContent>
									{databases.map((candidate) => (
										<SelectItem key={candidate.id} value={candidate.id}>
											<DatabaseIcon dialect={candidate.type} className='size-3.5' />
											{candidate.id}
										</SelectItem>
									))}
								</SelectContent>
							</Select>
						)}
						{databases.length === 1 && (
							<span className='flex items-center gap-2 text-sm text-muted-foreground'>
								<DatabaseIcon dialect={database?.type} className='size-3.5' />
								{databaseId}
							</span>
						)}
						<div className='flex-1' />
						<Button
							variant='ghost'
							size='sm'
							className='h-8 gap-1.5'
							onClick={() =>
								setDraft((previous) => ({ ...previous, sql: formatSQL(previous.sql, database?.type) }))
							}
						>
							<AlignLeft className='size-3.5' />
							Format
						</Button>
						<Button
							variant='outline'
							size='sm'
							className='h-8 gap-1.5'
							onClick={() => editorRef.current?.trigger('toolbar', SQL_ASSIST_ACTION_ID, null)}
						>
							<Sparkles className='size-3.5' />
							Ask AI
							<kbd className='font-sans text-[10px] opacity-60'>{MOD_KEY}L</kbd>
						</Button>
						<Button size='sm' className='h-8 gap-1.5' onClick={runAtCursor} disabled={run.isPending}>
							{run.isPending ? (
								<Loader2 className='size-3.5 animate-spin' />
							) : (
								<Play className='size-3.5' />
							)}
							Run
							<kbd className='font-sans text-[10px] opacity-60'>{MOD_KEY}↵</kbd>
						</Button>
					</div>
					<ResizablePanelGroup orientation='vertical' className='min-h-0 flex-1'>
						<ResizablePanel id='sql' defaultSize='45%' minSize={120}>
							<SqlCodeEditor
								value={draft.sql}
								onChange={(sql) => setDraft((previous) => ({ ...previous, sql }))}
								onMount={(instance) => {
									editorRef.current = instance;
									instance.focus();
								}}
								onRun={runAtCursor}
								assist={assist}
							/>
						</ResizablePanel>
						<ResizableSeparator withHandle />
						<ResizablePanel id='results' minSize={120}>
							<SqlResults isRunning={run.isPending} error={run.error?.message} result={run.data} />
						</ResizablePanel>
					</ResizablePanelGroup>
				</div>
			</ResizablePanel>
		</ResizablePanelGroup>
	);
}

interface SqlResultsProps {
	isRunning: boolean;
	error: string | undefined;
	result:
		| {
				columns: string[];
				rows: Record<string, unknown>[];
				rowCount: number;
				defaultLimit: number | null;
				durationMs: number;
		  }
		| undefined;
}

function SqlResults({ isRunning, error, result }: SqlResultsProps) {
	if (isRunning) {
		return (
			<ResultMessage>
				<Loader2 className='size-4 animate-spin' />
				Running…
			</ResultMessage>
		);
	}
	if (error) {
		return (
			<div className='h-full overflow-auto p-4'>
				<pre className='whitespace-pre-wrap rounded-md bg-destructive/10 p-3 font-mono text-xs text-destructive'>
					{error}
				</pre>
			</div>
		);
	}
	if (!result) {
		return (
			<ResultMessage>
				{MOD_KEY}↵ runs the statement under the cursor · {MOD_KEY}L asks AI to write or change it
			</ResultMessage>
		);
	}
	return (
		<div className='flex h-full min-h-0 flex-col'>
			<div className='shrink-0 border-b px-3 py-1.5 text-xs text-muted-foreground'>{describeResult(result)}</div>
			<TableDisplay
				data={result.rows}
				columns={result.columns}
				className='min-h-0 flex-1'
				tableContainerClassName='flex-1 rounded-none border-0'
				emptyLabel='No rows returned'
				maxRowsBeforePagination={ROWS_PER_PAGE}
			/>
		</div>
	);
}

function ResultMessage({ children }: { children: React.ReactNode }) {
	return (
		<div className='flex h-full items-center justify-center gap-2 p-4 text-center text-sm text-muted-foreground'>
			{children}
		</div>
	);
}

function describeResult(result: NonNullable<SqlResultsProps['result']>): string {
	const count = `${result.rowCount.toLocaleString()} ${result.rowCount === 1 ? 'row' : 'rows'}`;
	const duration =
		result.durationMs < 1000 ? `${result.durationMs} ms` : `${(result.durationMs / 1000).toFixed(1)} s`;
	const notes = [
		...(result.defaultLimit === result.rowCount
			? [`limited to ${result.defaultLimit.toLocaleString()} rows, add your own LIMIT to read more`]
			: []),
		...(result.rows.length < result.rowCount ? [`showing the first ${result.rows.length.toLocaleString()}`] : []),
	];
	return [count, duration, ...notes].join(' · ');
}

function previewQuery(table: SqlCatalogTable): string {
	const name = qualifiedTableName(table);
	return TOP_CLAUSE_DIALECTS.has(table.databaseType)
		? `SELECT TOP ${PREVIEW_ROWS} * FROM ${name}`
		: `SELECT * FROM ${name} LIMIT ${PREVIEW_ROWS}`;
}

/** One draft per project, kept in the browser so the query survives a reload. The route loads the project before it renders. */
function useDraftStorage() {
	const projectId = useQuery(trpc.project.getCurrent.queryOptions()).data?.id;
	return useMemo(() => createLocalStorage<SqlDraft>(`nao-sql-editor-draft:${projectId}`, { sql: '' }), [projectId]);
}
