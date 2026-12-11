import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { applyTableLayout } from '@nao/shared/query-table';
import { Code, Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { QueryTable } from '@nao/shared/query-table';
import { DataTableCard } from '@/components/data-table-card';
import { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';
import { SqlQueryDisplay } from '@/components/tool-calls/sql-query-display';
import { Button } from '@/components/ui/button';
import { useChatId } from '@/hooks/use-chat-id';
import { useSourceQuery } from '@/hooks/use-source-query';
import { cn } from '@/lib/utils';

const EMPTY_COLUMNS: string[] = [];
const EMPTY_ROWS: Record<string, unknown>[] = [];

interface QueryTableCardProps {
	table: QueryTable;
	/** Given, formatting edits are saved to the chat. */
	onSave?: (next: QueryTable) => Promise<void>;
}

/** A table drawn from a query result of the chat, with its layout applied and its SQL one click away. */
export function QueryTableCard({ table, onSave }: QueryTableCardProps) {
	const chatId = useChatId();
	const { sourceQuery, sourceData, isLoadingRows } = useSourceQuery(table.query_id);
	const [isEditOpen, setIsEditOpen] = useState(false);
	const [isShowingSql, setIsShowingSql] = useState(false);
	const columns = sourceData?.columns ?? EMPTY_COLUMNS;
	const rows = (sourceData?.data as Record<string, unknown>[] | undefined) ?? EMPTY_ROWS;
	const sqlQuery = sourceQuery?.input?.sql_query;
	const shown = useMemo(() => applyTableLayout(columns, rows, table), [columns, rows, table]);
	const conditionalFormats = useMemo(
		() => sanitizeConditionalFormats(table.conditional_formats) ?? {},
		[table.conditional_formats],
	);

	if (isLoadingRows) {
		return <div className='my-2 text-foreground/50 text-sm'>Loading table...</div>;
	}

	if (rows.length === 0) {
		return (
			<div className='my-2 text-foreground/50 text-sm'>
				Could not display the table because the data is missing.
			</div>
		);
	}

	const saveFormats = async (formats: ColumnConditionalFormats) => {
		await onSave?.({ ...table, conditional_formats: Object.keys(formats).length > 0 ? formats : undefined });
	};

	const actions = (
		<>
			{sqlQuery && (
				<Button
					variant='ghost-muted'
					size='icon-xs'
					className={cn('hover:rounded-full hover:bg-accent/70', isShowingSql && 'rounded-full bg-accent/70')}
					onClick={() => setIsShowingSql((isShowing) => !isShowing)}
					title={isShowingSql ? 'Hide SQL query' : 'View SQL query'}
				>
					<Code className='size-3 text-muted-foreground/70' />
				</Button>
			)}
			{onSave && (
				<Button
					variant='ghost-muted'
					size='icon-xs'
					className='hover:rounded-full hover:bg-accent/70'
					onClick={() => setIsEditOpen(true)}
					title='Edit formatting'
				>
					<Pencil className='size-3 text-muted-foreground/70' />
				</Button>
			)}
		</>
	);

	return (
		<div className='my-2'>
			<DataTableCard
				data={shown.rows}
				columns={shown.columns}
				columnLabels={shown.columnLabels}
				title={table.title}
				chatId={chatId ?? undefined}
				conditionalFormats={conditionalFormats}
				headerActions={actions}
				className='-mx-3'
			/>
			{isShowingSql && sqlQuery && <SqlQueryDisplay query={sqlQuery} className='-mx-3 mt-2' />}
			{onSave && (
				<TableFormatEditDialog
					open={isEditOpen}
					onOpenChange={setIsEditOpen}
					columns={shown.columns}
					data={shown.rows}
					formats={conditionalFormats}
					onSave={saveFormats}
					description='Apply conditional formatting to columns. Changes are saved to the chat.'
				/>
			)}
		</div>
	);
}
