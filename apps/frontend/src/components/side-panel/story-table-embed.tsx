import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { Code, Pencil } from 'lucide-react';
import { memo, useMemo, useState } from 'react';
import { applyTableLayout } from '@nao/shared/query-table';
import { parseTableTag } from '@nao/shared/story-segments';
import { StoryChartQueryView } from './story-chart-query';
import { StoryEmbedFallback } from './story-embed-fallback';
import type { QueryTableRows } from '@nao/shared/query-table';
import type { ParsedTableBlock } from '@nao/shared/story-segments';
import type { ReactNode } from 'react';
import type { StoryQuerySqlSource } from '@/contexts/story-query-sql';

import { DataTableCard } from '@/components/data-table-card';
import { TableFormatEditDialog } from '@/components/tool-calls/display-table-edit-dialog';
import { Button } from '@/components/ui/button';
import { useStoryChartEdit } from '@/contexts/story-chart-edit';
import { useStoryEmbedData } from '@/contexts/story-embed-data';
import { useStoryQuerySql } from '@/contexts/story-query-sql';
import { useStoryTableEdit } from '@/contexts/story-table-edit';
import { useSourceQuery } from '@/hooks/use-source-query';
import { cn } from '@/lib/utils';

export const StoryTableEmbed = memo(function StoryTableEmbed({
	table,
	dragHandle,
	dragHandlePlacement = 'trailing',
}: {
	table: ParsedTableBlock;
	dragHandle?: React.ReactNode;
	dragHandlePlacement?: 'leading' | 'trailing';
}) {
	const embedData = useStoryEmbedData();
	const embedSourceData = embedData?.[table.queryId];
	const { sourceData: agentSourceData } = useSourceQuery(embedSourceData ? undefined : table.queryId);
	const sourceData = embedSourceData ?? agentSourceData;

	if (!sourceData?.data || !Array.isArray(sourceData.data)) {
		return (
			<StoryEmbedFallback dragHandle={dragHandle} dragHandlePlacement={dragHandlePlacement}>
				Table data unavailable (query: {table.queryId})
			</StoryEmbedFallback>
		);
	}

	return (
		<StoryTableWithQuery table={table} columns={sourceData.columns ?? []} rows={sourceData.data}>
			{({ queryButton, columns, columnLabels, rows }) => (
				<DataTableCard
					data={rows}
					columns={columns}
					columnLabels={columnLabels}
					title={table.title}
					conditionalFormats={table.conditionalFormats}
					leadingHeader={dragHandlePlacement === 'leading' ? dragHandle : undefined}
					headerActions={
						<>
							{dragHandlePlacement === 'leading' ? null : dragHandle}
							{queryButton}
							<StoryTableEditControls table={table} data={rows} columns={columns} />
						</>
					}
				/>
			)}
		</StoryTableWithQuery>
	);
});

/**
 * A story table with its columns, sort and limit applied, and a button that shows the SQL behind it when the
 * story can serve its queries.
 */
export function StoryTableWithQuery({
	table,
	columns,
	rows,
	children,
}: {
	table: ParsedTableBlock;
	columns: string[];
	rows: Record<string, unknown>[];
	children: (view: QueryTableRows & { queryButton: ReactNode }) => ReactNode;
}) {
	const source = useStoryTableQuerySource();
	const shown = useMemo(() => applyTableLayout(columns, rows, table), [columns, rows, table]);
	const [isShowingQuery, setIsShowingQuery] = useState(false);
	const queryButton = source ? (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			className={cn('hover:rounded-full hover:bg-accent/70', isShowingQuery && 'rounded-full bg-accent/70')}
			onClick={() => setIsShowingQuery((isShowing) => !isShowing)}
			title={isShowingQuery ? 'Hide SQL query' : 'View SQL query'}
		>
			<Code className='size-3 text-muted-foreground/70' />
		</Button>
	) : null;

	return (
		<div className='flex flex-col gap-2'>
			{children({ ...shown, queryButton })}
			{isShowingQuery && source && <StoryChartQueryView queryId={table.queryId} source={source} />}
		</div>
	);
}

/**
 * Renders an Edit (pencil) button + formatting dialog for a story-embedded table
 * when the surrounding story provides a `saveTable` handler and the block carries
 * its original `rawTag`. Persists edits back into the story's `<table>` block.
 */
export function StoryTableEditControls({
	table,
	data,
	columns,
}: {
	table: ParsedTableBlock;
	data: Record<string, unknown>[];
	columns: string[];
}) {
	const edit = useStoryTableEdit();
	const [isEditOpen, setIsEditOpen] = useState(false);

	const rawTag = table.rawTag;
	if (!edit || !rawTag) {
		return null;
	}

	const formats = sanitizeConditionalFormats(table.conditionalFormats) ?? {};
	const written = parseTableTag(rawTag) ?? table;

	return (
		<>
			<Button
				variant='ghost-muted'
				size='icon-xs'
				className='hover:rounded-full hover:bg-accent/70'
				onClick={() => setIsEditOpen(true)}
				title='Edit formatting'
			>
				<Pencil className='size-3 text-muted-foreground/70' />
			</Button>
			<TableFormatEditDialog
				open={isEditOpen}
				onOpenChange={setIsEditOpen}
				columns={columns}
				data={data}
				formats={formats}
				onSave={(next) =>
					edit.saveTable(rawTag, {
						query_id: written.queryId,
						title: written.title || undefined,
						columns: written.columns,
						sort: written.sort,
						limit: written.limit,
						conditional_formats: next,
					})
				}
				isSaving={edit.isSaving}
				description='Apply conditional formatting to columns. Changes are saved to the story as a new version.'
			/>
		</>
	);
}

/** The story's own query source when it has filters, else the saved story being edited. */
function useStoryTableQuerySource(): StoryQuerySqlSource | null {
	const querySqlSource = useStoryQuerySql();
	const story = useStoryChartEdit()?.story;
	const chatId = story?.chatId;
	const storySlug = story?.storySlug;
	return useMemo(() => {
		if (querySqlSource) {
			return querySqlSource;
		}
		return chatId && storySlug ? { api: { kind: 'owned', chatId, storySlug }, selections: {} } : null;
	}, [querySqlSource, chatId, storySlug]);
}
