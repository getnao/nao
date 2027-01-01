import type { ParsedTableBlock } from '@nao/shared/story-segments';

import { QueryTableCard } from '@/components/query-table-card';
import { StoryTableSkeleton } from '@/components/story-embeds';
import { useChatId } from '@/hooks/use-chat-id';
import { useSourceQuery } from '@/hooks/use-source-query';

/** A table tag of an answer, drawn from the rows of the query the chat ran. */
export function ChatQueryTable({ table }: { table: ParsedTableBlock }) {
	const { sourceQuery, sourceData, isLoadingRows } = useSourceQuery(table.queryId);
	const chatId = useChatId();

	if (isLoadingRows) {
		return <StoryTableSkeleton />;
	}
	if (!sourceQuery || !Array.isArray(sourceData?.data)) {
		return (
			<div className='my-2 rounded-lg border border-dashed p-4 text-center text-sm text-muted-foreground'>
				Table data unavailable (query: {table.queryId})
			</div>
		);
	}

	return (
		<QueryTableCard
			table={table}
			data={sourceData.data as Record<string, unknown>[]}
			columns={sourceData.columns ?? []}
			chatId={chatId}
		/>
	);
}
