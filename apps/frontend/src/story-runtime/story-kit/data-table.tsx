import {
	createCellBackgroundResolver,
	rawNumberColumns,
	sanitizeConditionalFormats,
} from '@nao/shared/conditional-formatting';
import { TableDisplay } from '@nao/shared/table-display';
import {
	ChevronLeftIcon,
	ChevronRightIcon,
	ChevronsLeftIcon,
	ChevronsRightIcon,
	CopyIcon,
	DownloadIcon,
	MaximizeIcon,
	PencilIcon,
	XIcon,
} from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useClickOutside } from '../../hooks/use-click-outside';
import { copyTable, exportTable, isStoryExport, requestTableFormatEdit } from '../story-host';
import { blockRef } from './block-config';
import { useStoryEditing } from './hooks';
import { Block, BlockState } from './block';
import { isNumericColumn, withNumericValues } from './columns';
import { getStoryNumberLocale } from './format';
import { useBlockData } from './use-block-data';
import { useFittingPageSize } from './use-fitting-page-size';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { TablePaginationProps } from '@nao/shared/table-display';
import type { CSSProperties, ReactNode } from 'react';
import type { StoryTableExportFormat } from '@nao/shared/story-app';
import type { BlockDataSource, Row } from './use-block-data';
import type { BlockProps } from './block';

export type ColumnInput = string | { key: string; label?: string };

export interface DataTableProps extends BlockProps, BlockDataSource {
	columns?: ColumnInput[];
	maxRows?: number;
	maxHeight?: number;
	conditionalFormats?: ColumnConditionalFormats;
}

interface ResolvedColumn {
	key: string;
	label?: string;
	numeric: boolean;
}

const PAGE_SIZE = 10;
const PAGE_SIZE_OPTIONS = [10, 20, 50, 100];

export function DataTable(props: DataTableProps) {
	const {
		queryId,
		data,
		sql,
		databaseId,
		filters,
		params,
		columns,
		maxRows,
		maxHeight = 420,
		conditionalFormats,
		...block
	} = props;
	const source = useBlockData({ queryId, data, sql, databaseId, filters, params });
	const editingEnabled = useStoryEditing();
	const [fullscreen, setFullscreen] = useState(false);
	const title = block.title ?? 'table';
	const formats = useMemo(() => sanitizeConditionalFormats(conditionalFormats) ?? {}, [conditionalFormats]);

	return (
		<Block kind='data-table' queryId={queryId} {...block}>
			<BlockState data={source}>
				{(resultRows, resultColumns) => {
					const rows = capRows(resultRows, maxRows);
					const visible = resolveColumns(rows, resultColumns, columns);
					const editFormat = () =>
						requestTableFormatEdit({
							block: blockRef('DataTable', props),
							formats,
							columns: visible.map((column) => column.key),
							rows,
						});
					return (
						<div className='nao-table-wrap'>
							<div className='nao-table__toolbar'>
								<TableActions
									rows={rows}
									columns={visible}
									filename={title}
									onEditFormat={editingEnabled ? editFormat : undefined}
									onFullscreen={() => setFullscreen(true)}
								/>
							</div>
							<TableView rows={rows} columns={visible} formats={formats} maxHeight={maxHeight} fitBlock />
							{fullscreen && (
								<FullscreenOverlay
									title={title}
									onClose={() => setFullscreen(false)}
									actions={<TableActions rows={rows} columns={visible} filename={title} />}
								>
									<TableView rows={rows} columns={visible} formats={formats} />
								</FullscreenOverlay>
							)}
						</div>
					);
				}}
			</BlockState>
		</Block>
	);
}

function resolveColumns(rows: Row[], resultColumns: string[], columns?: ColumnInput[]): ResolvedColumn[] {
	const inputs: ColumnInput[] = columns ?? resultColumns;
	return inputs.map((input) => {
		const spec = typeof input === 'string' ? { key: input } : input;
		return { key: spec.key, label: spec.label, numeric: isNumericColumn(rows, spec.key) };
	});
}

interface TableActionsProps {
	rows: Row[];
	columns: ResolvedColumn[];
	filename: string;
	onEditFormat?: () => void;
	onFullscreen?: () => void;
}

function TableActions({ rows, columns, filename, onEditFormat, onFullscreen }: TableActionsProps) {
	const [exportMenuOpen, setExportMenuOpen] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);

	useClickOutside(
		{ containerRef: menuRef, enabled: exportMenuOpen, onClickOutside: () => setExportMenuOpen(false) },
		[exportMenuOpen],
	);

	const columnKeys = columns.map((column) => column.key);
	const handleCopy = () => copyTable(columnKeys, rows);
	const handleExport = (format: StoryTableExportFormat) => {
		exportTable(format, filename, columnKeys, rows);
		setExportMenuOpen(false);
	};

	return (
		<div className='nao-table__actions'>
			{onEditFormat && (
				<button type='button' onClick={onEditFormat} title='Edit formatting' aria-label='Edit formatting'>
					<PencilIcon />
				</button>
			)}
			{!isStoryExport() && (
				<>
					<button type='button' onClick={handleCopy} title='Copy rows' aria-label='Copy rows'>
						<CopyIcon />
					</button>
					<div className='nao-table__export' ref={menuRef}>
						<button
							type='button'
							onClick={() => setExportMenuOpen((current) => !current)}
							title='Export data'
							aria-label='Export data'
						>
							<DownloadIcon />
						</button>
						{exportMenuOpen && (
							<div className='nao-table__export-menu'>
								<button type='button' onClick={() => handleExport('csv')}>
									CSV
								</button>
								<button type='button' onClick={() => handleExport('xlsx')}>
									Excel (XLSX)
								</button>
							</div>
						)}
					</div>
				</>
			)}
			{onFullscreen && (
				<button type='button' onClick={onFullscreen} title='View fullscreen' aria-label='View fullscreen'>
					<MaximizeIcon />
				</button>
			)}
		</div>
	);
}

interface FullscreenOverlayProps {
	title: string;
	onClose: () => void;
	actions: ReactNode;
	children: ReactNode;
}

function FullscreenOverlay({ title, onClose, actions, children }: FullscreenOverlayProps) {
	const closeButtonRef = useRef<HTMLButtonElement>(null);

	useEffect(() => {
		const opener = document.activeElement;
		closeButtonRef.current?.focus();
		return () => {
			if (opener instanceof HTMLElement) {
				opener.focus();
			}
		};
	}, []);

	useEffect(() => {
		const closeOnEscape = (event: KeyboardEvent) => {
			if (event.key === 'Escape') {
				onClose();
			}
		};
		document.addEventListener('keydown', closeOnEscape);
		return () => document.removeEventListener('keydown', closeOnEscape);
	}, [onClose]);

	return (
		<div className='nao-table__overlay' role='dialog' aria-modal='true' aria-label={title}>
			<div className='nao-table__overlay-card'>
				<div className='nao-table__toolbar'>
					{actions}
					<button
						ref={closeButtonRef}
						type='button'
						className='nao-table__overlay-close'
						onClick={onClose}
						aria-label='Close fullscreen'
					>
						<XIcon />
					</button>
				</div>
				{children}
			</div>
		</div>
	);
}

interface TableViewProps {
	rows: Row[];
	columns: ResolvedColumn[];
	formats: ColumnConditionalFormats;
	maxHeight?: number;
	fitBlock?: boolean;
}

function TableView({ rows, columns, formats, maxHeight, fitBlock = false }: TableViewProps) {
	const tableRef = useRef<HTMLDivElement>(null);
	const pageSize = useFittingPageSize(tableRef, PAGE_SIZE, rows.length, fitBlock);
	const capsHeight = maxHeight !== undefined && pageSize <= PAGE_SIZE;
	const style = capsHeight ? ({ '--nao-table-max-height': `${maxHeight}px` } as CSSProperties) : undefined;
	const tableRows = useMemo(
		() =>
			withNumericValues(
				rows,
				columns.filter((column) => column.numeric).map((column) => column.key),
			),
		[columns, rows],
	);
	const cellBackground = useMemo(() => createCellBackgroundResolver(tableRows, formats), [formats, tableRows]);
	const rawColumns = useMemo(() => rawNumberColumns(formats), [formats]);
	return (
		<div className='nao-table' style={style} ref={tableRef}>
			<TableDisplay
				data={tableRows}
				cellBackground={cellBackground}
				columns={columns.map((column) => column.key)}
				columnLabels={columnLabelsOf(columns)}
				maxRowsBeforePagination={pageSize}
				compactFooter
				humanizeColumnLabels
				numberLocale={getStoryNumberLocale()}
				rawNumberColumns={rawColumns}
				renderPagination={(pagination) => <TableFooter {...pagination} />}
			/>
		</div>
	);
}

function capRows(rows: Row[], maxRows: number | undefined): Row[] {
	return maxRows !== undefined && Number.isInteger(maxRows) && maxRows > 0 ? rows.slice(0, maxRows) : rows;
}

function columnLabelsOf(columns: ResolvedColumn[]): Record<string, string> {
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
