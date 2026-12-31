import { formatCount, pluralize } from '@nao/shared';
import { flexRender, getCoreRowModel, getSortedRowModel, useReactTable } from '@tanstack/react-table';
import { ArrowDown, ArrowUp, ArrowUpDown, ExternalLink } from 'lucide-react';
import { useMemo, useState } from 'react';
import type { ColumnDef, Header, Row, SortingState } from '@tanstack/react-table';

import type { TestDataDiff, TestDataDiffRow } from '@/components/settings/test-run-types';
import { cn } from '@/lib/utils';

type Cell = NonNullable<TestDataDiffRow['expected']>[number];
type CellStatus = NonNullable<TestDataDiffRow['statuses']>[number];
type RowKind = 'match' | 'differ' | 'missing' | 'extra';
type Tolerances = TestDataDiff['tolerances'];

/** Short names of the two sides of the diff: removed rows only exist on the first, added ones on the second. */
interface DiffSides {
	removed: string;
	added: string;
}

interface GridRow {
	kind: RowKind;
	row: TestDataDiffRow;
}

const GUTTER_COLUMN_WIDTH = 32;
/** Side names longer than this are cut in the cells. */
const SIDE_LABEL_MAX_CHARACTERS = 16;
const DATA_COLUMN_MIN_WIDTH = 60;
/** Past this width a column truncates its values, which the user can still widen it to read. */
const DATA_COLUMN_MAX_WIDTH = 360;
/** Width of a character of the 12px monospace cells. */
const MONO_CHAR_WIDTH = 7.3;
/** Horizontal padding of a cell. */
const CELL_PADDING = 22;
/** Horizontal padding of a header, with room for its sort icon. */
const HEADER_PADDING = 36;
const MISSING_COLUMN_PREFIX = '− ';
const COMPARISON_SETTINGS_URL = 'https://docs.getnao.io/nao-agent/context-engineering/evaluation#comparison-tolerances';

/**
 * The rows of two sides cell by cell in a spreadsheet that fills its pane, whose columns sort and resize, under a line
 * that sums up the differences. A changed cell shows the second side's value next to the first one's, named.
 */
export function TestDataDiffView({ diff, sides }: { diff: TestDataDiff; sides: DiffSides }) {
	const rows = useMemo(() => diff.rows.map((row) => ({ kind: rowKind(row), row })), [diff.rows]);
	const notes = listDiffNotes(diff, sides);
	const showsNumberComparison = hasUnequalNumbers(diff);

	return (
		<div className='flex min-h-0 min-w-0 flex-1 flex-col text-xs'>
			<DiffSummary diff={diff} rows={rows} sides={sides} />
			<DiffGrid diff={diff} rows={rows} sides={sides} />
			{(notes.length > 0 || showsNumberComparison) && (
				<div className='flex shrink-0 flex-wrap gap-x-3 border-t bg-muted/40 px-3 py-1 text-muted-foreground'>
					{notes.map((note) => (
						<span key={note}>{note}</span>
					))}
					{showsNumberComparison && <NumberComparisonNote tolerances={diff.tolerances} />}
				</div>
			)}
		</div>
	);
}

function NumberComparisonNote({ tolerances }: { tolerances: Tolerances }) {
	return (
		<span>
			{describeNumberComparison(tolerances)}.{' '}
			<a
				href={COMPARISON_SETTINGS_URL}
				target='_blank'
				rel='noopener noreferrer'
				className='inline-flex items-center gap-1 underline hover:text-foreground'
			>
				Set in test.comparison
				<ExternalLink className='size-3' />
			</a>
		</span>
	);
}

function DiffSummary({ diff, rows, sides }: { diff: TestDataDiff; rows: GridRow[]; sides: DiffSides }) {
	const differences = summarizeDifferences(diff, rows, sides);
	return (
		<p className='shrink-0 border-b px-3 py-1.5 text-muted-foreground'>
			{diff.isTruncated && `In the first ${rows.length} ${pluralize('row', rows.length)}: `}
			{differences.length > 0 ? differences.join(' · ') : describeMatch(rows.length, diff.isTruncated)}
		</p>
	);
}

function describeMatch(rowCount: number, isTruncated: boolean): string {
	return isTruncated ? 'everything matches.' : `All ${rowCount} ${pluralize('row', rowCount)} match.`;
}

function DiffGrid({ diff, rows, sides }: { diff: TestDataDiff; rows: GridRow[]; sides: DiffSides }) {
	const [sorting, setSorting] = useState<SortingState>([]);
	const { removed, added } = sides;
	const columns = useMemo(() => buildColumns(diff, { removed, added }), [diff, removed, added]);
	const table = useReactTable({
		data: rows,
		columns,
		state: { sorting },
		onSortingChange: setSorting,
		getCoreRowModel: getCoreRowModel(),
		getSortedRowModel: getSortedRowModel(),
		columnResizeMode: 'onChange',
		sortDescFirst: false,
		defaultColumn: { minSize: DATA_COLUMN_MIN_WIDTH },
	});

	return (
		<div className='min-h-0 flex-1 overflow-auto bg-background'>
			<table
				className='table-fixed border-collapse font-mono text-xs'
				style={{ width: table.getTotalSize(), minWidth: '100%' }}
			>
				<thead className='sticky top-0 z-10 bg-muted'>
					{table.getHeaderGroups().map((headerGroup) => (
						<tr key={headerGroup.id}>
							{headerGroup.headers.map((header) => (
								<DiffGridHeader
									key={header.id}
									header={header}
									isMissing={diff.missingColumns.includes(header.column.id)}
									sides={sides}
								/>
							))}
							<th aria-hidden className='border-b' />
						</tr>
					))}
				</thead>
				<tbody>
					{table.getRowModel().rows.map((row) => (
						<DiffGridRow key={row.id} row={row} sides={sides} />
					))}
					{rows.length === 0 && (
						<tr>
							<td
								colSpan={columns.length + 1}
								className='px-2 py-3 text-center font-sans text-muted-foreground'
							>
								No rows on either side.
							</td>
						</tr>
					)}
				</tbody>
			</table>
		</div>
	);
}

function DiffGridHeader({
	header,
	isMissing,
	sides,
}: {
	header: Header<GridRow, unknown>;
	isMissing: boolean;
	sides: DiffSides;
}) {
	const { column } = header;
	const sorted = column.getIsSorted();
	const SortIcon = sorted === 'asc' ? ArrowUp : sorted === 'desc' ? ArrowDown : ArrowUpDown;
	return (
		<th
			style={{ width: header.getSize() }}
			className={cn(
				'group relative h-7 border-r border-b p-0 text-left font-normal whitespace-nowrap',
				isMissing ? 'text-destructive' : 'text-muted-foreground',
			)}
		>
			{column.getCanSort() && (
				<button
					type='button'
					onClick={column.getToggleSortingHandler()}
					className='flex h-7 w-full cursor-pointer items-center gap-1 px-2 text-left hover:text-foreground'
					title={isMissing ? `Missing from ${sides.added}` : `Sort by ${column.id}`}
				>
					<span className='min-w-0 flex-1 truncate'>
						{isMissing && MISSING_COLUMN_PREFIX}
						{column.id}
					</span>
					<SortIcon
						className={cn(
							'size-3 shrink-0',
							sorted ? 'text-foreground' : 'opacity-0 transition-opacity group-hover:opacity-60',
						)}
					/>
				</button>
			)}
			{column.getCanResize() && (
				<div
					role='separator'
					aria-label={`Resize ${column.id}`}
					onMouseDown={header.getResizeHandler()}
					onTouchStart={header.getResizeHandler()}
					onDoubleClick={() => column.resetSize()}
					className={cn(
						'absolute top-0 -right-0.5 z-10 h-full w-1 cursor-col-resize touch-none select-none hover:bg-primary/60',
						column.getIsResizing() && 'bg-primary',
					)}
				/>
			)}
		</th>
	);
}

function DiffGridRow({ row, sides }: { row: Row<GridRow>; sides: DiffSides }) {
	const { kind } = row.original;
	return (
		<tr
			className={cn(
				'[&>td]:border-b [&>td]:border-border/70',
				kind === 'missing' && 'bg-muted/50 text-muted-foreground',
				kind === 'extra' && 'bg-muted/50',
			)}
		>
			{row.getVisibleCells().map((cell) => (
				<td
					key={cell.id}
					className={cn(
						'h-[26px] overflow-hidden border-r text-ellipsis whitespace-nowrap',
						cell.column.id === 'gutter' ? 'bg-muted/60 px-1' : 'px-2',
					)}
				>
					{flexRender(cell.column.columnDef.cell, cell.getContext())}
				</td>
			))}
			<td className='px-2 font-sans whitespace-nowrap text-muted-foreground'>{describeRow(kind, sides)}</td>
		</tr>
	);
}

function buildColumns(diff: TestDataDiff, sides: DiffSides): ColumnDef<GridRow>[] {
	const gutterColumn: ColumnDef<GridRow> = {
		id: 'gutter',
		size: GUTTER_COLUMN_WIDTH,
		minSize: GUTTER_COLUMN_WIDTH,
		enableSorting: false,
		enableResizing: false,
		header: '',
		cell: ({ row, table }) => <RowNumber position={table.getRowModel().rows.indexOf(row) + 1} />,
	};
	const sideLabelLength = sideLabel(sides.removed).length;
	const dataColumns = diff.columns.map((column, index): ColumnDef<GridRow> => {
		const isMissingColumn = diff.missingColumns.includes(column);
		const valueOf = (row: TestDataDiffRow) => shownValue(row, index, isMissingColumn);
		return {
			id: column,
			size: fitColumnWidth({ diff, column, index, isMissingColumn, sideLabelLength }),
			accessorFn: (gridRow) => valueOf(gridRow.row),
			sortingFn: (left, right) => compareCells(valueOf(left.original.row), valueOf(right.original.row)),
			cell: ({ row }) => (
				<DiffCell
					row={row.original.row}
					index={index}
					isMissingColumn={isMissingColumn}
					sides={sides}
					tolerances={diff.tolerances}
				/>
			),
		};
	});
	return [gutterColumn, ...dataColumns];
}

/** Wide enough for the header and the longest value of a column, both values of a changed cell included. */
function fitColumnWidth({
	diff,
	column,
	index,
	isMissingColumn,
	sideLabelLength,
}: {
	diff: TestDataDiff;
	column: string;
	index: number;
	isMissingColumn: boolean;
	sideLabelLength: number;
}): number {
	const longestValue = Math.max(
		0,
		...diff.rows.map((row) => countShownCharacters(row, index, isMissingColumn, sideLabelLength)),
	);
	const headerLength = column.length + (isMissingColumn ? MISSING_COLUMN_PREFIX.length : 0);
	const width = Math.max(
		headerLength * MONO_CHAR_WIDTH + HEADER_PADDING,
		longestValue * MONO_CHAR_WIDTH + CELL_PADDING,
	);
	return Math.round(Math.min(DATA_COLUMN_MAX_WIDTH, Math.max(DATA_COLUMN_MIN_WIDTH, width)));
}

function countShownCharacters(
	row: TestDataDiffRow,
	index: number,
	isMissingColumn: boolean,
	sideLabelLength: number,
): number {
	const status = row.statuses?.[index];
	const expected = formatCell(row.expected?.[index] ?? null);
	const actual = formatCell(row.actual?.[index] ?? null);
	if (status === 'differ') {
		return actual.length + sideLabelLength + expected.length + 3;
	}
	if (status === 'close') {
		return expected.length + actual.length + 1;
	}
	return formatCell(shownValue(row, index, isMissingColumn)).length;
}

function RowNumber({ position }: { position: number }) {
	return (
		<span className='block text-center font-sans text-[11px] text-muted-foreground/70 tabular-nums'>
			{position}
		</span>
	);
}

function DiffCell({
	row,
	index,
	isMissingColumn,
	sides,
	tolerances,
}: {
	row: TestDataDiffRow;
	index: number;
	isMissingColumn: boolean;
	sides: DiffSides;
	tolerances: Tolerances;
}) {
	const actual = row.actual?.[index] ?? null;
	const expected = row.expected?.[index] ?? null;
	const status: CellStatus | null = row.statuses?.[index] ?? null;
	const shown = shownValue(row, index, isMissingColumn);
	const alignment = typeof shown === 'number' ? 'text-right' : undefined;
	const numberComparison = areNumbers(actual, expected) ? describeNumberComparison(tolerances) : null;
	if (isMissingColumn && row.expected) {
		return <CellValue value={expected} className={cn('block text-muted-foreground', alignment)} />;
	}
	if (status === 'differ') {
		return (
			<ChangedCell
				expected={expected}
				actual={actual}
				sides={sides}
				numberComparison={numberComparison}
				className={alignment}
			/>
		);
	}
	if (status === 'close') {
		return (
			<span
				className={cn('-mx-2 block bg-amber-500/10 px-2 leading-[26px]', alignment)}
				title={`Close enough to pass. ${numberComparison}.`}
			>
				<CellValue value={actual} />
				<sup className='ml-1 text-[10px] text-amber-700 dark:text-amber-400'>
					≈<CellValue value={expected} />
				</sup>
			</span>
		);
	}
	return <CellValue value={shown} className={cn('block', alignment)} />;
}

function ChangedCell({
	expected,
	actual,
	sides,
	numberComparison,
	className,
}: {
	expected: Cell;
	actual: Cell;
	sides: DiffSides;
	numberComparison: string | null;
	className?: string;
}) {
	const values = `${sides.added}: ${formatCell(actual)}, ${sides.removed}: ${formatCell(expected)}`;
	return (
		<span
			className={cn('-mx-2 block bg-destructive/[0.08] px-2 leading-[26px]', className)}
			title={numberComparison ? `${values}. ${numberComparison}.` : values}
		>
			<CellValue value={actual} className='font-medium text-destructive' />
			<span className='ml-2 font-sans text-muted-foreground'>
				{sideLabel(sides.removed)} <CellValue value={expected} className='font-mono' />
			</span>
		</span>
	);
}

function CellValue({ value, className }: { value: Cell; className?: string }) {
	return (
		<span className={cn(value === null && 'text-muted-foreground/70 italic', className)}>{formatCell(value)}</span>
	);
}

function formatCell(value: Cell): string {
	return value === null ? 'null' : String(value);
}

function sideLabel(name: string): string {
	return name.length > SIDE_LABEL_MAX_CHARACTERS ? `${name.slice(0, SIDE_LABEL_MAX_CHARACTERS - 1)}…` : name;
}

/** The answer's value when the answer has this row and column, even a null one, else the expected value. */
function shownValue(row: TestDataDiffRow, index: number, isMissingColumn: boolean): Cell {
	const side = row.actual && !isMissingColumn ? row.actual : row.expected;
	return side?.[index] ?? null;
}

/** Orders numbers by value and the rest as text, with empty cells last. */
function compareCells(left: Cell, right: Cell): number {
	if (left === null || right === null) {
		return left === right ? 0 : left === null ? 1 : -1;
	}
	if (typeof left === 'number' && typeof right === 'number') {
		return left - right;
	}
	return String(left).localeCompare(String(right), undefined, { numeric: true });
}

function rowKind(row: TestDataDiffRow): RowKind {
	if (!row.actual) {
		return 'missing';
	}
	if (!row.expected) {
		return 'extra';
	}
	return row.statuses?.every((status) => status !== 'differ') ? 'match' : 'differ';
}

function describeRow(kind: RowKind, sides: DiffSides): string | null {
	switch (kind) {
		case 'missing':
			return `missing from ${sides.added}`;
		case 'extra':
			return `not in ${sides.removed}`;
		case 'differ':
		case 'match':
			return null;
	}
}

function summarizeDifferences(diff: TestDataDiff, rows: GridRow[], sides: DiffSides): string[] {
	const changedCellCount = rows.reduce((total, row) => total + countChangedCells(row.row, diff), 0);
	const missingRowCount = rows.filter((row) => row.kind === 'missing').length;
	const extraRowCount = rows.filter((row) => row.kind === 'extra').length;
	const missingColumnCount = diff.missingColumns.length;
	return [
		changedCellCount > 0 &&
			`${changedCellCount} ${pluralize('value', changedCellCount)} ${changedCellCount === 1 ? 'differs' : 'differ'}`,
		missingRowCount > 0 && `${missingRowCount} ${pluralize('row', missingRowCount)} missing from ${sides.added}`,
		extraRowCount > 0 && `${extraRowCount} ${pluralize('row', extraRowCount)} not in ${sides.removed}`,
		missingColumnCount > 0 &&
			`${missingColumnCount} ${pluralize('column', missingColumnCount)} missing from ${sides.added}`,
	].filter((difference): difference is string => Boolean(difference));
}

/** Cells of a column the answer lacks also differ, but the summary already counts that column once. */
function countChangedCells(row: TestDataDiffRow, diff: TestDataDiff): number {
	return (
		row.statuses?.filter(
			(status, index) => status === 'differ' && !diff.missingColumns.includes(diff.columns[index]),
		).length ?? 0
	);
}

/** What the grid does not show: columns left out of the comparison, and rows past the stored ones. */
function listDiffNotes(diff: TestDataDiff, sides: DiffSides): string[] {
	const notes: string[] = [];
	if (diff.extraColumns.length > 0) {
		notes.push(`Not compared: ${diff.extraColumns.join(', ')}, only in ${sides.added}.`);
	}
	if (diff.isTruncated) {
		notes.push(
			`First rows only, out of ${diff.expectedRowCount} in ${sides.removed} and ${diff.actualRowCount} in ${sides.added}.`,
		);
	}
	return notes;
}

function hasUnequalNumbers(diff: TestDataDiff): boolean {
	return diff.rows.some((row) =>
		row.statuses?.some(
			(status, index) =>
				status !== 'match' && areNumbers(row.actual?.[index] ?? null, row.expected?.[index] ?? null),
		),
	);
}

function areNumbers(actual: Cell, expected: Cell): boolean {
	return typeof actual === 'number' && typeof expected === 'number';
}

/** The cells show the values before rounding, which alone do not tell why two close numbers differ. */
function describeNumberComparison({ decimals, rtol, atol }: Tolerances): string {
	const tolerances = `compared with rtol ${rtol} and atol ${atol}`;
	if (decimals === undefined) {
		return `Numbers ${tolerances}`;
	}
	const significantDigits = decimals > 0 ? ` (at least ${formatCount(decimals, 'significant digit')})` : '';
	return `Floats rounded to ${formatCount(decimals, 'decimal')}${significantDigits}, then numbers ${tolerances}`;
}
