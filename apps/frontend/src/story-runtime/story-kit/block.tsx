import { joinClassNames } from '@nao/shared/class-names';
import { partAttributes } from '@nao/shared/story-parts';
import { STORY_QUERY_ACCESS_DENIED_MESSAGE } from '@nao/shared/story-app';
import {
	ChartNoAxesColumnIcon,
	CodeIcon,
	DownloadIcon,
	EllipsisIcon,
	MapIcon,
	PencilIcon,
	TableIcon,
} from 'lucide-react';
import { lazy, Suspense, useLayoutEffect, useRef, useState } from 'react';
import { useClickOutside } from '../../hooks/use-click-outside';
import {
	exportTable,
	isPrintMode,
	isStoryExport,
	requestBlockAsk,
	requestBlockEdit,
	requestBlockMenu,
} from '../story-host';
import { useQueryData, useStoryEditing } from './hooks';
import type { StoryBlockEditRequest, StoryTableExportFormat } from '@nao/shared/story-app';
import type { CSSProperties, ReactNode, RefObject } from 'react';
import type { QueryDataResult } from './hooks';
import type { BlockData, Row } from './use-block-data';

export interface BlockProps {
	queryId?: string;
	title?: string;
	description?: string;
	className?: string;
	style?: CSSProperties;
}

interface BlockFrameProps extends BlockProps {
	kind: string;
	edit?: StoryBlockEditRequest;
	/** The rows the block draws, offered as a table and as an export; without it, the rows of `queryId`. */
	source?: BlockData;
	children: ReactNode;
}

type BlockView = 'visual' | 'data' | 'query';

interface BlockRows {
	rows: Row[];
	columns: string[];
}

const BlockTable = lazy(() => import('./table-view').then((module) => ({ default: module.BlockTable })));
/** Its highlighter and formatter would weigh on every exported story, where the SQL cannot be opened. */
const QuerySql = import.meta.env.STORY_STANDALONE
	? () => null
	: lazy(() => import('./query-sql').then((module) => ({ default: module.QuerySql })));

/** Below this, a block such as a KPI has no room for a toolbar, a table or SQL: the host shows them. */
const SMALL_BLOCK_SIZE = { width: 280, height: 200 };
const ALTERNATE_VIEW_BODY_STYLE: CSSProperties = {
	display: 'flex',
	flexDirection: 'column',
	minHeight: 0,
	overflow: 'auto',
};

const ASK_AGENT_LABEL =
	'Edit with the agent: describe in the chat everything you want changed in this block, the agent rewrites it for you.';

export function Block({
	kind,
	queryId,
	title,
	description,
	className,
	style,
	edit,
	source,
	children,
}: BlockFrameProps) {
	const editingEnabled = useStoryEditing();
	const blockRef = useRef<HTMLElement>(null);
	const [view, setView] = useState<BlockView>('visual');
	const [alternateViewSize, setAlternateViewSize] = useState<CSSProperties>();
	const isSmall = useIsSmallBlock(blockRef);
	const isInteractive = !isStoryExport() && !isPrintMode();
	const offersViews = isInteractive && kind !== 'data-table';
	const canViewQuery = offersViews && queryId !== undefined;
	const queryRows = useQueryData(queryId ?? '', { enabled: canViewQuery && !source });
	const blockRows = offersViews ? readBlockRows(source ?? fromQueryData(queryRows)) : null;
	const hasViews = canViewQuery || blockRows !== null;
	const canEdit = editingEnabled && kind !== 'data-table';
	const shownView = resolveShownView(view, blockRows, canViewQuery);

	const showView = (next: BlockView) => {
		if (shownView === 'visual' && next !== 'visual') {
			setAlternateViewSize(measureVisualSize(blockRef.current));
		}
		setView(next);
	};

	const openMenu = ({ right, bottom }: DOMRect) =>
		requestBlockMenu({
			block: { kind, title, queryId: canViewQuery ? queryId : undefined },
			anchor: { x: right, y: bottom },
			columns: blockRows?.columns ?? [],
			rows: blockRows?.rows ?? [],
			edit: canEdit ? edit : undefined,
		});

	return (
		<section
			ref={blockRef}
			className={joinClassNames('nao-block', `nao-${kind}`, className)}
			style={shownView === 'visual' ? style : { ...style, ...alternateViewSize }}
			data-nao-block-kind={kind}
			data-nao-block-title={title || undefined}
			data-nao-block-query={queryId}
			data-nao-block-view={shownView}
		>
			{(title || description || hasViews || canEdit) && (
				<header className='nao-block__header'>
					<div className='nao-block__heading'>
						{title && (
							<h3 className='nao-block__title' {...partAttributes({ kind: 'title' })}>
								{title}
							</h3>
						)}
						{description && (
							<p className='nao-block__description' {...partAttributes({ kind: 'description' })}>
								{description}
							</p>
						)}
					</div>
					{hasViews && isSmall && shownView === 'visual' ? (
						<div className='nao-block__actions'>
							<button
								type='button'
								className='nao-block__action'
								onClick={(event) => openMenu(event.currentTarget.getBoundingClientRect())}
								aria-label='Block actions'
								aria-haspopup='menu'
							>
								<EllipsisIcon />
							</button>
						</div>
					) : (
						(hasViews || canEdit) && (
							<div className='nao-block__actions'>
								{hasViews && (
									<BlockAction
										label={kind === 'point-map' ? 'View map' : 'View chart'}
										onClick={() => showView('visual')}
										pressed={shownView === 'visual'}
									>
										{kind === 'point-map' ? <MapIcon /> : <ChartNoAxesColumnIcon />}
									</BlockAction>
								)}
								{blockRows && (
									<BlockAction
										label='View data'
										onClick={() => showView('data')}
										pressed={shownView === 'data'}
									>
										<TableIcon />
									</BlockAction>
								)}
								{canViewQuery && (
									<BlockAction
										label='View SQL query'
										onClick={() => showView('query')}
										pressed={shownView === 'query'}
									>
										<CodeIcon />
									</BlockAction>
								)}
								{blockRows && (
									<ExportMenu
										rows={blockRows.rows}
										columns={blockRows.columns}
										filename={title || kind}
										className='nao-block__action'
									/>
								)}
								{canEdit &&
									(edit ? (
										<BlockAction label='Edit chart' onClick={() => requestBlockEdit(edit)}>
											<PencilIcon />
										</BlockAction>
									) : (
										<BlockAction
											label={ASK_AGENT_LABEL}
											onClick={() => requestBlockAsk({ kind, title, queryId })}
										>
											<PencilIcon />
										</BlockAction>
									))}
							</div>
						)
					)}
				</header>
			)}
			<div className='nao-block__body' style={shownView === 'visual' ? undefined : ALTERNATE_VIEW_BODY_STYLE}>
				{shownView === 'visual' ? (
					children
				) : (
					<Suspense fallback={<div className='nao-skeleton' aria-busy='true' />}>
						<AlternateView view={shownView} queryId={queryId} blockRows={blockRows} />
					</Suspense>
				)}
			</div>
		</section>
	);
}

interface ExportMenuProps {
	rows: Row[];
	columns: string[];
	columnLabels?: Record<string, string>;
	filename: string;
	className?: string;
}

/** A download button opening the CSV and Excel exports of rows. */
export function ExportMenu({ rows, columns, columnLabels, filename, className }: ExportMenuProps) {
	const [isOpen, setIsOpen] = useState(false);
	const menuRef = useRef<HTMLDivElement>(null);

	useClickOutside({ containerRef: menuRef, enabled: isOpen, onClickOutside: () => setIsOpen(false) }, [isOpen]);

	const handleExport = (format: StoryTableExportFormat) => {
		exportTable(format, filename, columns, rows, columnLabels);
		setIsOpen(false);
	};

	return (
		<div className='nao-table__export' ref={menuRef}>
			<button
				type='button'
				className={className}
				onClick={() => setIsOpen((current) => !current)}
				aria-label='Export data'
				aria-expanded={isOpen}
				{...(className ? { 'data-tooltip': 'Export data' } : { title: 'Export data' })}
			>
				<DownloadIcon />
			</button>
			{isOpen && (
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
	);
}

interface AlternateViewProps {
	view: Exclude<BlockView, 'visual'>;
	queryId?: string;
	blockRows: BlockRows | null;
}

function AlternateView({ view, queryId, blockRows }: AlternateViewProps) {
	if (view === 'query' && queryId !== undefined) {
		return <QuerySql queryId={queryId} />;
	}
	if (view === 'data' && blockRows) {
		return <BlockTable rows={blockRows.rows} columns={blockRows.columns} />;
	}
	return null;
}

interface BlockActionProps {
	label: string;
	onClick: () => void;
	pressed?: boolean;
	children: ReactNode;
}

/** The tooltip is drawn in CSS: the frame has no host UI to borrow one from. */
function BlockAction({ label, onClick, pressed, children }: BlockActionProps) {
	return (
		<button
			type='button'
			className='nao-block__action'
			onClick={onClick}
			aria-label={label}
			aria-pressed={pressed}
			data-tooltip={label}
		>
			{children}
		</button>
	);
}

/** The table or SQL takes the place of the visual without moving the page or growing a block sized by its content. */
function measureVisualSize(block: HTMLElement | null): CSSProperties | undefined {
	return block ? { width: block.offsetWidth, maxWidth: '100%', height: block.offsetHeight } : undefined;
}

function useIsSmallBlock(blockRef: RefObject<HTMLElement | null>): boolean {
	const [isSmall, setIsSmall] = useState(false);
	useLayoutEffect(() => {
		const block = blockRef.current;
		if (!block || typeof ResizeObserver === 'undefined') {
			return;
		}
		const measure = () =>
			setIsSmall(block.offsetWidth < SMALL_BLOCK_SIZE.width || block.offsetHeight < SMALL_BLOCK_SIZE.height);
		measure();
		const observer = new ResizeObserver(measure);
		observer.observe(block);
		return () => observer.disconnect();
	}, [blockRef]);
	return isSmall;
}

function readBlockRows(source: BlockData | undefined): BlockRows | null {
	if (source?.status !== 'ready' || source.rows.length === 0) {
		return null;
	}
	return { rows: source.rows, columns: source.columns };
}

function fromQueryData(result: QueryDataResult): BlockData | undefined {
	return result.status === 'success'
		? { status: 'ready', rows: result.data as Row[], columns: result.columns, error: null }
		: undefined;
}

/** Rows that reload under a filter take the block back to its visual until they are ready again. */
function resolveShownView(view: BlockView, blockRows: BlockRows | null, canViewQuery: boolean): BlockView {
	if (view === 'data' && !blockRows) {
		return 'visual';
	}
	if (view === 'query' && !canViewQuery) {
		return 'visual';
	}
	return view;
}

interface BlockStateProps {
	data: BlockData & { refetch: () => void };
	emptyMessage?: string;
	children: (rows: NonNullable<BlockData['rows']>, columns: string[]) => ReactNode;
}

export function BlockState({ data, emptyMessage = 'No rows.', children }: BlockStateProps) {
	if (data.status === 'loading') {
		return <div className='nao-skeleton' aria-busy='true' />;
	}
	if (data.status === 'error') {
		if (data.error === STORY_QUERY_ACCESS_DENIED_MESSAGE) {
			return <div className='nao-block__state'>Data unavailable with your current access.</div>;
		}
		return (
			<div className='nao-block__state nao-block__state--error' role='alert'>
				{data.error}
				<button type='button' onClick={data.refetch}>
					Retry
				</button>
			</div>
		);
	}
	if (data.rows.length === 0) {
		return <div className='nao-block__state'>{emptyMessage}</div>;
	}
	return <>{children(data.rows, data.columns)}</>;
}
