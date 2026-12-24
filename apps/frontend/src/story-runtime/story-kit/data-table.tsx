import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { CopyIcon, MaximizeIcon, PencilIcon, XIcon } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { copyTable, isStoryExport, requestTableFormatEdit } from '../story-host';
import { blockRef } from './block-config';
import { useStoryEditing } from './hooks';
import { Block, BlockState, ExportMenu } from './block';
import { columnLabelsOf, resolveColumns, TableView } from './table-view';
import { useBlockData } from './use-block-data';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { ReactNode } from 'react';
import type { BlockDataSource, Row } from './use-block-data';
import type { BlockProps } from './block';
import type { ColumnInput, ResolvedColumn } from './table-view';

export type { ColumnInput } from './table-view';

export interface DataTableProps extends BlockProps, BlockDataSource {
	columns?: ColumnInput[];
	maxRows?: number;
	maxHeight?: number;
	conditionalFormats?: ColumnConditionalFormats;
}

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

interface TableActionsProps {
	rows: Row[];
	columns: ResolvedColumn[];
	filename: string;
	onEditFormat?: () => void;
	onFullscreen?: () => void;
}

function TableActions({ rows, columns, filename, onEditFormat, onFullscreen }: TableActionsProps) {
	const columnKeys = columns.map((column) => column.key);
	const columnLabels = columnLabelsOf(columns);
	const handleCopy = () => copyTable(columnKeys, rows, columnLabels);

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
					<ExportMenu rows={rows} columns={columnKeys} columnLabels={columnLabels} filename={filename} />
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

function capRows(rows: Row[], maxRows: number | undefined): Row[] {
	return maxRows !== undefined && Number.isInteger(maxRows) && maxRows > 0 ? rows.slice(0, maxRows) : rows;
}
