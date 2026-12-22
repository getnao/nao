import { useLayoutEffect, useRef, useState } from 'react';
import { TableDisplay } from './display-table';
import type { CSSProperties } from 'react';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { executeSql } from '@nao/shared/tools';
import type { QueryRowsSource } from '@/hooks/use-query-rows';
import { useFullQueryOutput, useServerPaginatedRows } from '@/hooks/use-query-rows';
import { cn } from '@/lib/utils';

const PAGE_SIZE = 10;

/** Pixel heights of the shared table's header, rows and compact footer. */
const TABLE_HEADER_HEIGHT = 37;
const TABLE_ROW_HEIGHT = 29;
const TABLE_FOOTER_HEIGHT = 41;

interface SqlResultDisplayProps {
	output: executeSql.Output;
	rowsSource?: QueryRowsSource;
	conditionalFormats?: ColumnConditionalFormats;
	/** Fills the height of its parent: as many rows per page as fit, stretched to leave no gap below them. */
	fillHeight?: boolean;
}

/** Conditional formatting scales colors over every row, so it switches the table to the full result. */
export function SqlResultDisplay({
	output,
	rowsSource,
	conditionalFormats,
	fillHeight = false,
}: SqlResultDisplayProps) {
	const containerRef = useRef<HTMLDivElement>(null);
	const fittingRows = useFittingRows(containerRef, fillHeight);
	const pageSize = fittingRows?.pageSize ?? PAGE_SIZE;
	const needsAllRows = Object.keys(conditionalFormats ?? {}).length > 0;
	const fullResult = useFullQueryOutput(output, rowsSource, { enabled: needsAllRows });
	const pagedRows = useServerPaginatedRows(
		needsAllRows ? undefined : rowsSource,
		output.data as Record<string, unknown>[],
		pageSize,
	);
	const rows = needsAllRows ? ((fullResult.output ?? output).data as Record<string, unknown>[]) : pagedRows.rows;
	const isLoadingRows = needsAllRows ? fullResult.isLoadingRows : pagedRows.isLoadingRows;

	return (
		<div
			ref={containerRef}
			className={cn('flex min-h-0 flex-col', fillHeight && 'flex-1')}
			style={fittingRows ? ({ '--table-row-height': `${fittingRows.rowHeight}px` } as CSSProperties) : undefined}
		>
			<TableDisplay
				data={rows}
				serverPagination={needsAllRows ? undefined : pagedRows.serverPagination}
				columns={output.columns}
				className={cn(fillHeight && 'flex-1')}
				tableContainerClassName={cn(
					'rounded-none border-0 bg-transparent',
					fillHeight ? 'flex-1 [&_tbody_tr]:h-(--table-row-height)' : 'max-h-80',
				)}
				maxRowsBeforePagination={pageSize}
				emptyLabel={isLoadingRows ? 'Loading rows...' : undefined}
				compactFooter
				conditionalFormats={conditionalFormats}
			/>
		</div>
	);
}

function useFittingRows(containerRef: React.RefObject<HTMLDivElement | null>, enabled: boolean) {
	const [height, setHeight] = useState(0);

	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!enabled || !container) {
			return;
		}
		const measure = () => setHeight(container.clientHeight);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(container);
		return () => observer.disconnect();
	}, [containerRef, enabled]);

	if (!enabled || height === 0) {
		return undefined;
	}
	const rowsHeight = height - TABLE_HEADER_HEIGHT - TABLE_FOOTER_HEIGHT;
	const pageSize = Math.max(1, Math.floor(rowsHeight / TABLE_ROW_HEIGHT));
	return { pageSize, rowHeight: Math.max(TABLE_ROW_HEIGHT, rowsHeight / pageSize) };
}
