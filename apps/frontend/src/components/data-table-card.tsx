import { partAttributes } from '@nao/shared/story-parts';
import { memo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { Copy, Download, Maximize2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { DataExportFormat } from '@/components/export-data-menu';
import { ExportDataMenu } from '@/components/export-data-menu';
import { TableDisplay } from '@/components/tool-calls/display-table';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { useDateFormat } from '@/hooks/use-date-format';
import { tableToTsv } from '@/lib/table-export';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface DataTableCardProps {
	columns: string[];
	columnLabels?: Record<string, string>;
	data: Record<string, unknown>[];
	title?: string;
	className?: string;
	tableContainerClassName?: string;
	maxRowsBeforePagination?: number;
	chatId?: string;
	conditionalFormats?: ColumnConditionalFormats;
	leadingHeader?: ReactNode;
	/** Extra toolbar controls rendered before the copy/download/fullscreen actions. */
	headerActions?: ReactNode;
	/** Shown in place of the rows, such as the query behind them. */
	replacementBody?: ReactNode;
}

export const DataTableCard = memo(
	({
		columns,
		columnLabels,
		data,
		title,
		className,
		tableContainerClassName,
		maxRowsBeforePagination = 10,
		chatId,
		conditionalFormats,
		leadingHeader,
		headerActions,
		replacementBody,
	}: DataTableCardProps) => {
		const [isFullscreen, setIsFullscreen] = useState(false);
		const logDownload = useMutation(trpc.analyticsEvent.logChatDownload.mutationOptions());
		const dateFormat = useDateFormat();

		const resolvedColumns = columns.length > 0 ? columns : inferColumns(data);

		if (resolvedColumns.length === 0) {
			return null;
		}

		const handleCopy = () =>
			navigator.clipboard.writeText(tableToTsv(resolvedColumns, data, dateFormat, columnLabels));
		const handleExport = (format: DataExportFormat) => {
			if (chatId) {
				logDownload.mutate({ chatId, format, title });
			}
		};

		return (
			<div data-slot='data-table-card' className={cn('flex flex-col gap-2 border rounded-lg pt-2', className)}>
				<div
					className={cn(
						'flex items-center gap-1 px-3',
						title || leadingHeader ? 'justify-between' : 'justify-end',
					)}
				>
					{title || leadingHeader ? (
						<div className='flex min-w-0 items-center gap-1'>
							{leadingHeader}
							{title ? (
								<span className='text-sm font-medium truncate' {...partAttributes({ kind: 'title' })}>
									{title}
								</span>
							) : null}
						</div>
					) : null}
					<div className='flex items-center gap-1'>
						{headerActions}
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className='hover:rounded-full hover:bg-accent/70'
							onClick={handleCopy}
							title='Copy rows'
						>
							<Copy className='size-3 text-muted-foreground/70' />
						</Button>
						<ExportDataMenu
							columns={resolvedColumns}
							columnLabels={columnLabels}
							data={data}
							filename={title || 'table'}
							onExport={handleExport}
						>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full hover:bg-accent/70'
								title='Export data'
							>
								<Download className='size-3 text-muted-foreground/70' />
							</Button>
						</ExportDataMenu>
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className='hover:rounded-full hover:bg-accent/70'
							onClick={() => setIsFullscreen(true)}
							title='View fullscreen'
						>
							<Maximize2 className='size-3 text-muted-foreground/70' />
						</Button>
					</div>
				</div>

				{replacementBody ?? (
					<TableDisplay
						data={data}
						columns={resolvedColumns}
						columnLabels={columnLabels}
						tableContainerClassName={tableContainerClassName}
						maxRowsBeforePagination={maxRowsBeforePagination}
						compactFooter={true}
						conditionalFormats={conditionalFormats}
						humanizeColumnLabels={true}
					/>
				)}

				<Dialog open={isFullscreen} onOpenChange={setIsFullscreen}>
					<DialogContent className='flex max-h-[90vh] w-fit min-w-[32rem] max-w-[95vw] flex-col gap-2 sm:max-w-[95vw]'>
						<DialogTitle className='sr-only'>{title ?? 'Table'}</DialogTitle>
						<div className='flex flex-row justify-end gap-1 -my-1 px-5'>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full'
								onClick={handleCopy}
								title='Copy rows'
							>
								<Copy className='size-3.5' />
							</Button>
							<ExportDataMenu
								columns={resolvedColumns}
								columnLabels={columnLabels}
								data={data}
								filename={title || 'table'}
								onExport={handleExport}
							>
								<Button
									variant='ghost-muted'
									size='icon-xs'
									className='hover:rounded-full'
									title='Export data'
								>
									<Download className='size-3.5' />
								</Button>
							</ExportDataMenu>
						</div>
						<TableDisplay
							data={data}
							columns={resolvedColumns}
							columnLabels={columnLabels}
							className='min-h-0 min-w-0 overflow-hidden rounded-lg border'
							tableContainerClassName='max-h-[75vh] border-t-0'
							maxRowsBeforePagination={maxRowsBeforePagination}
							compactFooter={true}
							conditionalFormats={conditionalFormats}
							humanizeColumnLabels={true}
						/>
					</DialogContent>
				</Dialog>
			</div>
		);
	},
);

function inferColumns(data: Record<string, unknown>[]): string[] {
	const seen = new Set<string>();
	const columns: string[] = [];

	for (const row of data) {
		for (const column of Object.keys(row)) {
			if (seen.has(column)) {
				continue;
			}
			seen.add(column);
			columns.push(column);
		}
	}

	return columns;
}
