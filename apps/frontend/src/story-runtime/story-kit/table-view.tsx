import { joinClassNames } from '@nao/shared/class-names';
import { createCellBackgroundResolver } from '@nao/shared/conditional-formatting';
import { TableDisplay } from '@nao/shared/table-display';
import { ChevronLeftIcon, ChevronRightIcon, ChevronsLeftIcon, ChevronsRightIcon } from 'lucide-react';
import { useMemo, useRef } from 'react';
import { useFittingRows } from '../../hooks/use-fitting-rows';
import { isNumericColumn, withNumericValues } from './columns';
import { useFittingPageSize } from './use-fitting-page-size';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { TablePaginationProps } from '@nao/shared/table-display';
import type { CSSProperties } from 'react';
import type { Row } from './use-block-data';

export type ColumnInput = string | { key: string; label?: string };

export interface ResolvedColumn {
	key: string;
	label?: string;
	numeric: boolean;
}

const PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];
const NO_FORMATS: ColumnConditionalFormats = {};

/** The rows behind a chart, shown in place of it as the query returned them: raw column names and values. */
export function BlockTable({ rows, columns }: { rows: Row[]; columns: string[] }) {
	const rawColumns = useMemo(() => columns.map((key) => ({ key, numeric: false })), [columns]);
	return <TableView rows={rows} columns={rawColumns} formats={NO_FORMATS} humanizeLabels={false} fillHeight />;
}

export function resolveColumns(rows: Row[], resultColumns: string[], columns?: ColumnInput[]): ResolvedColumn[] {
	const inputs: ColumnInput[] = columns ?? resultColumns;
	return inputs.map((input) => {
		const spec = typeof input === 'string' ? { key: input } : input;
		return { key: spec.key, label: spec.label, numeric: isNumericColumn(rows, spec.key) };
	});
}

interface TableViewProps {
	rows: Row[];
	columns: ResolvedColumn[];
	formats: ColumnConditionalFormats;
	maxHeight?: number;
	humanizeLabels?: boolean;
	fitBlock?: boolean;
	/** Fills the height of its parent, as the table of a chart does in the chat. */
	fillHeight?: boolean;
}

export function TableView({
	rows,
	columns,
	formats,
	maxHeight,
	humanizeLabels = true,
	fitBlock = false,
	fillHeight = false,
}: TableViewProps) {
	const tableRef = useRef<HTMLDivElement>(null);
	const fittingRows = useFittingRows(tableRef, fillHeight);
	const grownPageSize = useFittingPageSize(tableRef, PAGE_SIZE, rows.length, fitBlock);
	const pageSize = fittingRows?.pageSize ?? grownPageSize;
	const capsHeight = maxHeight !== undefined && pageSize <= PAGE_SIZE;
	const style = {
		'--nao-table-max-height': capsHeight ? `${maxHeight}px` : undefined,
		'--nao-table-row-height': fittingRows && `${fittingRows.rowHeight}px`,
	} as CSSProperties;
	const tableRows = useMemo(
		() =>
			withNumericValues(
				rows,
				columns.filter((column) => column.numeric).map((column) => column.key),
			),
		[columns, rows],
	);
	const cellBackground = useMemo(() => createCellBackgroundResolver(tableRows, formats), [formats, tableRows]);
	return (
		<div className={joinClassNames('nao-table', fillHeight && 'nao-table--fill')} style={style} ref={tableRef}>
			<TableDisplay
				data={tableRows}
				cellBackground={cellBackground}
				columns={columns.map((column) => column.key)}
				columnLabels={columnLabelsOf(columns)}
				maxRowsBeforePagination={pageSize}
				compactFooter
				humanizeColumnLabels={humanizeLabels}
				renderPagination={(pagination) => <TableFooter {...pagination} />}
			/>
		</div>
	);
}

export function columnLabelsOf(columns: ResolvedColumn[]): Record<string, string> {
	return Object.fromEntries(
		columns.flatMap((column) => (column.label === undefined ? [] : [[column.key, column.label]])),
	);
}

function TableFooter({
	totalRows,
	pageIndex,
	pageSize,
	pageCount,
	onPageChange,
	onPageSizeChange,
}: TablePaginationProps) {
	const canPrevious = pageIndex > 0;
	const canNext = pageIndex < pageCount - 1;
	const pageSizeOptions = PAGE_SIZE_OPTIONS.includes(pageSize)
		? PAGE_SIZE_OPTIONS
		: [...PAGE_SIZE_OPTIONS, pageSize].sort((a, b) => a - b);

	return (
		<div className='nao-table__footer'>
			<span>{totalRows} rows</span>
			<div className='nao-table__pager'>
				<div className='nao-table__page-size'>
					<span>Rows per page</span>
					<select
						aria-label='Rows per page'
						value={pageSize}
						onChange={(event) => onPageSizeChange(Number(event.target.value))}
					>
						{pageSizeOptions.map((size) => (
							<option key={size} value={size}>
								{size}
							</option>
						))}
					</select>
				</div>
				<span>
					Page {pageIndex + 1} of {pageCount}
				</span>
				<div className='nao-table__pager-buttons'>
					<button
						type='button'
						onClick={() => onPageChange(0)}
						disabled={!canPrevious}
						aria-label='Go to first page'
					>
						<ChevronsLeftIcon />
					</button>
					<button
						type='button'
						onClick={() => onPageChange(pageIndex - 1)}
						disabled={!canPrevious}
						aria-label='Go to previous page'
					>
						<ChevronLeftIcon />
					</button>
					<button
						type='button'
						onClick={() => onPageChange(pageIndex + 1)}
						disabled={!canNext}
						aria-label='Go to next page'
					>
						<ChevronRightIcon />
					</button>
					<button
						type='button'
						onClick={() => onPageChange(pageCount - 1)}
						disabled={!canNext}
						aria-label='Go to last page'
					>
						<ChevronsRightIcon />
					</button>
				</div>
			</div>
		</div>
	);
}
