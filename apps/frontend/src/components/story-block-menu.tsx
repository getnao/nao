import { Code, FileSpreadsheet, Pencil, Table as TableIcon } from 'lucide-react';
import { useState } from 'react';
import type { StoryBlockEditPayload, StoryBlockMenuRequest } from '@nao/shared/story-app';
import type { StoryBlockReference } from '@nao/shared/types';
import type { ChartEditorView } from '@/components/tool-calls/display-chart-edit-dialog';
import type { DataExportFormat } from '@/components/export-data-menu';
import { SqlQueryDisplay } from '@/components/tool-calls/sql-query-display';
import { TableDisplay } from '@/components/tool-calls/display-table';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuSeparator,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useDateFormat } from '@/hooks/use-date-format';
import { exportStoryTable } from '@/lib/table-export';

type BlockViewDialog = Pick<StoryBlockMenuRequest, 'block' | 'columns' | 'rows'> &
	({ view: 'data' } | { view: 'query'; sql: string } | { view: 'query'; error: string });

interface StoryBlockMenuProps {
	/** Set while the menu is open, with the anchor of its button in the frame's container. */
	request: StoryBlockMenuRequest | null;
	onClose: () => void;
	loadSql: (queryId: string) => Promise<string>;
	onEdit?: (edit: StoryBlockEditPayload, view: ChartEditorView) => void;
	/** The editor `onEdit` opens shows the rows and the SQL too, so it is preferred to the read-only dialog. */
	editorShowsQuery?: boolean;
	onAsk?: (block: StoryBlockReference) => void;
}

/** The menu of a block too small for a toolbar. Drawn by the host: the frame of a KPI is too short to hold a menu. */
export function StoryBlockMenu({
	request,
	onClose,
	loadSql,
	onEdit,
	editorShowsQuery = false,
	onAsk,
}: StoryBlockMenuProps) {
	const dateFormat = useDateFormat();
	const [dialog, setDialog] = useState<BlockViewDialog | null>(null);

	return (
		<>
			{request && (
				<DropdownMenu open onOpenChange={(open) => !open && onClose()}>
					<DropdownMenuTrigger asChild>
						<span
							aria-hidden
							className='pointer-events-none absolute size-0'
							style={{ left: request.anchor.x, top: request.anchor.y }}
						/>
					</DropdownMenuTrigger>
					<DropdownMenuContent align='end' aria-label='Block actions'>
						<BlockMenuItems
							request={request}
							canAsk={onAsk !== undefined}
							canEdit={onEdit !== undefined}
							onView={(view) => {
								if (request.edit && onEdit && editorShowsQuery) {
									onEdit(request.edit, view);
								} else {
									void openReadOnly(request, view, loadSql).then(setDialog);
								}
							}}
							onExport={(format) =>
								exportStoryTable(
									{
										type: 'nao-story:export-table',
										format,
										filename: request.block.title || request.block.kind,
										columns: request.columns,
										rows: request.rows,
									},
									dateFormat,
								)
							}
							onEdit={() => (request.edit ? onEdit?.(request.edit, 'chart') : onAsk?.(request.block))}
						/>
					</DropdownMenuContent>
				</DropdownMenu>
			)}
			{dialog && <BlockViewDialog dialog={dialog} onClose={() => setDialog(null)} />}
		</>
	);
}

/** Moves the anchor from the frame to its container, which positions the menu. */
export function placeBlockMenu(
	request: StoryBlockMenuRequest,
	iframe: HTMLIFrameElement | null,
): StoryBlockMenuRequest {
	const { x, y } = request.anchor;
	return { ...request, anchor: { x: x + (iframe?.offsetLeft ?? 0), y: y + (iframe?.offsetTop ?? 0) } };
}

interface BlockMenuItemsProps {
	request: StoryBlockMenuRequest;
	canEdit: boolean;
	canAsk: boolean;
	onView: (view: 'data' | 'query') => void;
	onExport: (format: DataExportFormat) => void;
	onEdit: () => void;
}

function BlockMenuItems({ request, canEdit, canAsk, onView, onExport, onEdit }: BlockMenuItemsProps) {
	const hasRows = request.rows.length > 0;
	return (
		<>
			{hasRows && (
				<DropdownMenuItem onSelect={() => onView('data')}>
					<TableIcon />
					<span>View data</span>
				</DropdownMenuItem>
			)}
			{request.block.queryId && (
				<DropdownMenuItem onSelect={() => onView('query')}>
					<Code />
					<span>View SQL query</span>
				</DropdownMenuItem>
			)}
			{hasRows && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={() => onExport('csv')}>
						<FileSpreadsheet />
						<span>Download CSV</span>
					</DropdownMenuItem>
					<DropdownMenuItem onSelect={() => onExport('xlsx')}>
						<FileSpreadsheet />
						<span>Download Excel</span>
					</DropdownMenuItem>
				</>
			)}
			{(request.edit ? canEdit : canAsk) && (
				<>
					<DropdownMenuSeparator />
					<DropdownMenuItem onSelect={onEdit}>
						<Pencil />
						<span>{request.edit ? 'Edit chart' : 'Edit with the agent'}</span>
					</DropdownMenuItem>
				</>
			)}
		</>
	);
}

function BlockViewDialog({ dialog, onClose }: { dialog: BlockViewDialog; onClose: () => void }) {
	return (
		<Dialog open onOpenChange={(open) => !open && onClose()}>
			<DialogContent className='flex max-h-[min(80vh,40rem)] flex-col sm:max-w-3xl'>
				<DialogHeader>
					<DialogTitle>{dialog.block.title || 'Block'}</DialogTitle>
					<DialogDescription>{dialog.view === 'data' ? 'Data' : 'SQL query'}</DialogDescription>
				</DialogHeader>
				{dialog.view === 'data' ? (
					<TableDisplay
						data={dialog.rows}
						columns={dialog.columns}
						className='min-h-0'
						maxRowsBeforePagination={100}
					/>
				) : 'sql' in dialog ? (
					<SqlQueryDisplay query={dialog.sql} className='max-h-none min-h-0 rounded-md border' />
				) : (
					<p className='text-sm text-destructive'>{dialog.error}</p>
				)}
			</DialogContent>
		</Dialog>
	);
}

async function openReadOnly(
	{ block, columns, rows }: StoryBlockMenuRequest,
	view: 'data' | 'query',
	loadSql: (queryId: string) => Promise<string>,
): Promise<BlockViewDialog> {
	const shown = { block, columns, rows };
	if (view === 'data' || !block.queryId) {
		return { ...shown, view: 'data' };
	}
	try {
		return { ...shown, view, sql: await loadSql(block.queryId) };
	} catch (error) {
		return { ...shown, view, error: error instanceof Error ? error.message : 'The SQL could not be loaded.' };
	}
}
