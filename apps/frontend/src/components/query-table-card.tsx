import { selectTableData } from '@nao/shared/story-table-utils';
import { Code } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ReactNode } from 'react';
import type { ParsedTableBlock } from '@nao/shared/story-segments';

import type { StoryQuerySqlSource } from '@/contexts/story-query-sql';
import { DataTableCard } from '@/components/data-table-card';
import { StoryChartQueryView } from '@/components/side-panel/story-chart-query';
import { SqlQueryDisplay } from '@/components/tool-calls/sql-query-display';
import { Button } from '@/components/ui/button';
import { useStoryChartEdit } from '@/contexts/story-chart-edit';
import { useStoryQuerySql } from '@/contexts/story-query-sql';
import { useSourceQuerySql } from '@/hooks/use-source-query';
import { cn } from '@/lib/utils';

interface QueryTableCardProps {
	table: ParsedTableBlock;
	data: Record<string, unknown>[];
	columns: string[];
	chatId?: string;
	leadingHeader?: ReactNode;
	headerActions?: ReactNode;
}

/** A table tag drawn from its query result, with the columns and rows it selects and a toggle to its SQL. */
export function QueryTableCard({ table, data, columns, chatId, leadingHeader, headerActions }: QueryTableCardProps) {
	const [showQuery, setShowQuery] = useState(false);
	const filteredStorySql = useStoryQuerySql();
	const sqlQuery = useSourceQuerySql(filteredStorySql ? undefined : table.queryId);
	const editedStorySql = useEditedStoryQuerySql();
	const storyQuerySql = filteredStorySql ?? (sqlQuery ? null : editedStorySql);
	const selected = useMemo(() => selectTableData(table, columns, data), [table, columns, data]);
	const canViewQuery = Boolean(storyQuerySql || sqlQuery);

	return (
		<DataTableCard
			data={selected.rows}
			columns={selected.columns}
			columnLabels={table.columnLabels}
			title={table.title}
			chatId={chatId}
			conditionalFormats={table.conditionalFormats}
			leadingHeader={leadingHeader}
			headerActions={
				<>
					{headerActions}
					{canViewQuery && (
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className={cn(
								'hover:rounded-full hover:bg-accent/70',
								showQuery && 'rounded-full bg-accent',
							)}
							onClick={() => setShowQuery((current) => !current)}
							title={showQuery ? 'Hide SQL query' : 'View SQL query'}
						>
							<Code className='size-3 text-muted-foreground/70' />
						</Button>
					)}
				</>
			}
			replacementBody={
				showQuery ? (
					<div className='px-3 pb-3'>
						{storyQuerySql ? (
							<StoryChartQueryView queryId={table.queryId} source={storyQuerySql} />
						) : (
							sqlQuery && <SqlQueryDisplay query={sqlQuery} />
						)}
					</div>
				) : undefined
			}
		/>
	);
}

const NO_SELECTIONS = {};

/** The saved queries of the story being edited, for stories without a filter bar whose queries the chat does not hold. */
function useEditedStoryQuerySql(): StoryQuerySqlSource | null {
	const editedStory = useStoryChartEdit()?.story;
	return useMemo(
		() => (editedStory ? { api: { kind: 'owned', ...editedStory }, selections: NO_SELECTIONS } : null),
		[editedStory],
	);
}
