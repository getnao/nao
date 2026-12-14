import { useQuery } from '@tanstack/react-query';
import { Eye, EyeOff, FileText, Folder, Hammer, Maximize2, Minus, Plus, Sparkles, Table2, X } from 'lucide-react';
import { createContext, memo, useCallback, useContext, useMemo, useRef, useState } from 'react';
import { useDefaultLayout } from 'react-resizable-panels';
import type { LucideIcon } from 'lucide-react';
import type { MouseEvent, PointerEvent, ReactNode, WheelEvent } from 'react';

import type {
	ContextGraphColorMode,
	ContextGraphData,
	ContextGraphEdge,
	ContextGraphEdgeKind,
	ContextGraphLens,
	ContextGraphNode,
	ContextGraphUsageSignal,
	GraphLayout,
	GraphNodeGroup,
	PlacedNode,
} from '@/lib/context-graph';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '@/components/ui/resizable';
import { Spinner } from '@/components/ui/spinner';
import { useIsDarkMode } from '@/contexts/theme.provider';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { useResizeObserver } from '@/hooks/use-resize-observer';
import { updateContextGraphView, useContextGraphView } from '@/stores/context-graph-view';
import {
	edgePath,
	FILE_GROUPS,
	layoutGraph,
	neighbourIds,
	nodeGroup,
	nodeKindColor,
	pickLabels,
	selectGraphLens,
	TABLE_GROUPS,
	usageColor,
	usageOf,
	usageShare,
} from '@/lib/context-graph';
import { createLocalStorage } from '@/lib/local-storage';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface PanZoom {
	x: number;
	y: number;
	scale: number;
}

interface HoveredNode {
	node: PlacedNode;
	left: number;
	top: number;
}

const LENS_OPTIONS = [
	{ value: 'tables', label: 'Tables' },
	{ value: 'files', label: 'Files' },
	{ value: 'all', label: 'Both' },
] as const;
const COLOR_OPTIONS = [
	{ value: 'usage', label: 'Usage' },
	{ value: 'type', label: 'Type' },
] as const;
const SIGNAL_OPTIONS: ReadonlyArray<{ value: ContextGraphUsageSignal; label: string }> = [
	{ value: 'all', label: 'All tool calls' },
	{ value: 'read', label: 'Reads and lists' },
	{ value: 'grep', label: 'Grep and search hits' },
	{ value: 'sql', label: 'SQL queries' },
	{ value: 'skill', label: 'Skill loads' },
	{ value: 'chats', label: 'Chats' },
];
const KIND_ICONS: Record<ContextGraphNode['type'], LucideIcon> = { table: Table2, file: FileText, folder: Folder };
const EDGE_LABELS: Record<ContextGraphEdgeKind, string> = {
	ref: 'lineage',
	mention: 'mention',
	uses: 'uses',
	defines: 'model',
	path: 'path',
	pattern: 'pattern',
	name: 'name',
	contains: 'contains',
	bundles: 'skill file',
};
const EDGE_HELP: Record<ContextGraphEdgeKind, string> = {
	ref: 'dbt ref() lineage',
	mention: 'its description names the table',
	uses: 'the file names the table',
	defines: 'the dbt model of the table',
	path: 'writes its path',
	pattern: 'a glob, placeholder or folder covering it',
	name: 'names it in backticks',
	contains: 'inside a folder the context mentions',
	bundles: 'a file of the skill folder',
};
const EDGE_DASHES: Partial<Record<ContextGraphEdgeKind, string>> = {
	mention: '4 3',
	name: '4 3',
	pattern: '1 3',
	contains: '1 4',
};
const LENS_EDGE_KEYS: Record<ContextGraphLens, Array<{ label: string; dash?: string }>> = {
	tables: [{ label: 'dbt lineage' }, { label: 'description mention', dash: '4 3' }],
	files: [
		{ label: 'path or skill file' },
		{ label: 'pattern or folder', dash: '1 3' },
		{ label: 'name', dash: '4 3' },
	],
	all: [
		{ label: 'lineage, path, skill file or table' },
		{ label: 'pattern or folder', dash: '1 3' },
		{ label: 'name or mention', dash: '4 3' },
	],
};
const NODE_GROUP_LABELS: Record<GraphNodeGroup, string> = {
	context: 'In the context',
	queried: 'Queried, not in context',
	app: 'App views (admin mode)',
	dbt: 'dbt only, never queried',
	touched: 'Touched by the agent',
	untouched: 'Never touched',
};
const OUTSIDE_CONTEXT_DASH = '2 1.5';
const APP_VIEW_DASH = '0.5 2';
const SAMPLE_USAGE = { read: 1, list: 1, grep: 1, search: 1, skill: 1, sql: 1, chats: 1 };
const LEGEND_SECTIONS: Array<{ title: string; lenses: ContextGraphLens[]; groups: readonly GraphNodeGroup[] }> = [
	{ title: 'Tables', lenses: ['tables', 'all'], groups: TABLE_GROUPS },
	{ title: 'Files and folders', lenses: ['files', 'all'], groups: FILE_GROUPS },
];
/** The groups of nodes hidden from the legend, kept across visits. */
/** The tables only inferred from the dbt project start hidden: there can be thousands, and nobody queried them. */
const hiddenGroupsStorage = createLocalStorage<GraphNodeGroup[]>('nao-context-graph-hidden-groups', ['dbt']);
/** Lets a row of the side column point at its node in the graph while the pointer is on it. */
const SpotlightContext = createContext<(nodeId: string | null) => void>(() => undefined);

const REFRESH_WHILE_BUILDING_MS = 2_000;
const REFRESH_WHEN_READY_MS = 60_000;
const NODE_RADIUS_PX = { min: 4, max: 13, unused: 3 };
const LABEL_SIZE_PX = 11;
const LABELS_ALL_FROM_SCALE = 1.8;
const LABEL_MIN_DEGREE = 5;
const MOST_USED_LIMIT = 12;
const UNTOUCHED_PREVIEW = 8;
const ZOOM_STEP = 1.4;
const DOUBLE_TAP_ZOOM = 2;

/**
 * The graph page of the Context Hub: the files and tables of the context as a map of how they name each other,
 * shaded by how often the agent touched them in users' chats.
 */
export function ContextGraphView({ search, onOpenFile }: { search: string; onOpenFile: (path: string) => void }) {
	const graphQuery = useQuery({
		...trpc.contextExplorer.getGraph.queryOptions(),
		refetchInterval: (query) =>
			query.state.data?.status === 'building' || query.state.data?.addingDbtModels
				? REFRESH_WHILE_BUILDING_MS
				: REFRESH_WHEN_READY_MS,
	});
	const state = graphQuery.data;

	if (state?.graph) {
		return (
			<ContextGraphExplorer
				graph={state.graph}
				builtAt={state.builtAt}
				addingDbtModels={state.addingDbtModels}
				usageWindowDays={state.usageWindowDays}
				search={search.trim().toLowerCase()}
				onOpenFile={onOpenFile}
			/>
		);
	}
	return (
		<div className='flex h-full flex-col items-center justify-center gap-3 text-sm text-muted-foreground'>
			{state?.status === 'failed' || graphQuery.isError ? (
				<p>The graph could not be built: {state?.error ?? graphQuery.error?.message}</p>
			) : (
				<>
					<Spinner />
					<p>Mapping the context…</p>
				</>
			)}
		</div>
	);
}

function ContextGraphExplorer({
	graph,
	builtAt,
	addingDbtModels,
	usageWindowDays,
	search,
	onOpenFile,
}: {
	graph: ContextGraphData;
	builtAt: Date | string | null;
	addingDbtModels: boolean;
	usageWindowDays: number;
	search: string;
	onOpenFile: (path: string) => void;
}) {
	const { lens, colorMode, signal, selectedId, highlightedIds, caption } = useContextGraphView();
	const isDark = useIsDarkMode();
	const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: 'context-graph', storage: localStorage });

	const [hiddenGroups, setHiddenGroups] = useLocalStorage(hiddenGroupsStorage);
	const visible = useMemo(
		() => selectGraphLens(graph, lens, { showFolderContents: false, hiddenGroups }),
		[graph, lens, hiddenGroups],
	);
	const hiddenPointedKey = useMemo(
		() => hiddenIdsOf(visible.nodes, [...highlightedIds, ...(selectedId ? [selectedId] : [])]).join('\n'),
		[visible, highlightedIds, selectedId],
	);
	const shown = useMemo(
		() =>
			hiddenPointedKey
				? selectGraphLens(graph, lens, {
						showFolderContents: false,
						hiddenGroups,
						revealedIds: hiddenPointedKey.split('\n'),
					})
				: visible,
		[graph, lens, hiddenGroups, visible, hiddenPointedKey],
	);
	const groupCounts = useMemo(
		() => countNodeGroups(selectGraphLens(graph, lens, { showFolderContents: false }).nodes),
		[graph, lens],
	);
	const layout = useMemo(() => layoutGraph(shown.nodes, shown.edges), [shown]);
	const maxUsage = useMemo(() => Math.max(0, ...shown.nodes.map((node) => usageOf(node, signal))), [shown, signal]);
	const nodesById = useMemo(() => new Map(graph.nodes.map((node) => [node.id, node])), [graph]);
	const selected = selectedId ? (nodesById.get(selectedId) ?? null) : null;
	const paint = useMemo<NodePaint>(
		() => ({ colorMode, signal, maxUsage, isDark }),
		[colorMode, signal, maxUsage, isDark],
	);
	const pointedIds = useMemo(() => pointAt(shown.nodes, highlightedIds, search), [shown, highlightedIds, search]);
	const [spotlightId, setSpotlightId] = useState<string | null>(null);
	const toggleGroup = (group: GraphNodeGroup) =>
		setHiddenGroups((hidden) =>
			hidden.includes(group) ? hidden.filter((other) => other !== group) : [...hidden, group],
		);
	const isolateGroup = (group: GraphNodeGroup, sectionGroups: readonly GraphNodeGroup[]) =>
		setHiddenGroups((hidden) => isolateLegendGroup(hidden, group, sectionGroups));
	const select = useCallback((nodeId: string | null) => {
		setSpotlightId(null);
		updateContextGraphView({ selectedId: nodeId });
	}, []);

	return (
		<div className='flex h-full min-w-0 flex-col'>
			<header className='flex h-10 shrink-0 items-center gap-3 border-b px-3'>
				<h2 className='text-sm font-medium'>Graph</h2>
				<span className='text-xs text-muted-foreground tabular-nums'>
					{layout.nodes.length} nodes · {shown.edges.length} links
				</span>
				{addingDbtModels && (
					<span className='flex items-center gap-1.5 text-xs text-muted-foreground'>
						<Spinner className='size-3' />
						Adding the dbt models…
					</span>
				)}
				<div className='ml-auto flex items-center gap-2'>
					<SegmentedControl
						label='Show'
						options={LENS_OPTIONS}
						value={lens}
						onChange={(next) => updateContextGraphView({ lens: next, selectedId: null })}
					/>
					<span className='h-4 w-px bg-border' />
					<SegmentedControl
						label='Color by'
						options={COLOR_OPTIONS}
						value={colorMode}
						onChange={(next) => updateContextGraphView({ colorMode: next })}
					/>
				</div>
			</header>
			{highlightedIds.length > 0 && (
				<HighlightBar
					caption={caption}
					count={highlightedIds.length}
					onClear={() => updateContextGraphView({ highlightedIds: [], caption: null })}
				/>
			)}
			<ResizablePanelGroup
				orientation='horizontal'
				className='min-h-0 flex-1'
				defaultLayout={defaultLayout}
				onLayoutChanged={onLayoutChanged}
			>
				<ResizablePanel id='canvas' minSize='240px' className='flex'>
					<GraphCanvas
						layout={layout}
						paint={paint}
						pointedIds={pointedIds}
						spotlightId={spotlightId}
						selectedId={selectedId}
						onSelect={select}
						legend={
							<GraphLegend
								lens={lens}
								paint={paint}
								usageWindowDays={usageWindowDays}
								onSignalChange={(next) => updateContextGraphView({ signal: next })}
								groupCounts={groupCounts}
								hiddenGroups={hiddenGroups}
								onToggleGroup={toggleGroup}
								onIsolateGroup={isolateGroup}
							/>
						}
					/>
				</ResizablePanel>
				<ResizableSeparator />
				<ResizablePanel id='inspector' defaultSize='288px' minSize='220px' maxSize='60%'>
					<aside className='h-full overflow-y-auto' onPointerLeave={() => setSpotlightId(null)}>
						<SpotlightContext.Provider value={setSpotlightId}>
							{selected ? (
								<NodeInspector
									node={selected}
									graph={graph}
									nodesById={nodesById}
									paint={paint}
									onSelect={select}
									onClose={() => select(null)}
									onOpenFile={onOpenFile}
								/>
							) : (
								<GraphOverview
									nodes={shown.nodes}
									edgeCount={shown.edges.length}
									paint={paint}
									builtAt={builtAt}
									usageWindowDays={usageWindowDays}
									onSelect={select}
								/>
							)}
						</SpotlightContext.Provider>
					</aside>
				</ResizablePanel>
			</ResizablePanelGroup>
		</div>
	);
}

interface NodePaint {
	colorMode: ContextGraphColorMode;
	signal: ContextGraphUsageSignal;
	maxUsage: number;
	isDark: boolean;
}

/**
 * How a node looks in pixels: its radius, fill and outline, whatever the zoom. Tables outside the context have a dashed
 * outline, dotted and gray for the app views of admin mode; in type colors, the queried tables, the app views and the
 * files never touched are hollow.
 */
function paintNode(node: ContextGraphNode, degree: number, paint: NodePaint) {
	const group = nodeGroup(node);
	const isOutside = group === 'queried' || group === 'app' || group === 'dbt';
	const dash = group === 'app' ? APP_VIEW_DASH : isOutside ? OUTSIDE_CONTEXT_DASH : node.ignored ? '2 2' : undefined;
	if (paint.colorMode === 'type') {
		const color = group === 'app' ? 'var(--muted-foreground)' : nodeKindColor(node.type, paint.isDark);
		const isHollow = isOutside || group === 'untouched';
		return {
			radius: Math.min(NODE_RADIUS_PX.max, NODE_RADIUS_PX.min + Math.sqrt(degree) * 1.4),
			fill: isHollow ? 'var(--background)' : color,
			stroke: isHollow ? color : 'var(--background)',
			dash: group === 'queried' ? undefined : dash,
		};
	}
	const share = usageShare(usageOf(node, paint.signal), paint.maxUsage);
	if (share === 0) {
		return { radius: NODE_RADIUS_PX.unused, fill: 'var(--background)', stroke: 'var(--muted-foreground)', dash };
	}
	return {
		radius: NODE_RADIUS_PX.min + (NODE_RADIUS_PX.max - NODE_RADIUS_PX.min) * share,
		fill: usageColor(share, paint.isDark),
		stroke: isOutside ? 'var(--foreground)' : 'var(--background)',
		dash,
	};
}

function GraphCanvas({
	layout,
	paint,
	pointedIds,
	spotlightId,
	selectedId,
	onSelect,
	legend,
}: {
	layout: GraphLayout;
	paint: NodePaint;
	/** The nodes a search or the chat points at, the others fading out; null when nothing is pointed at. */
	pointedIds: Set<string> | null;
	/** The node of the side column row under the pointer, the only one left in full while it is set. */
	spotlightId: string | null;
	selectedId: string | null;
	onSelect: (nodeId: string | null) => void;
	legend: ReactNode;
}) {
	const containerRef = useRef<HTMLDivElement>(null);
	const setHoveredRef = useRef<(next: HoveredNode | null) => void>(() => undefined);
	const [size, setSize] = useState({ width: 1, height: 1 });
	const { panZoom, handlers, wasDragged, zoomBy, reset } = usePanZoom(layout);
	useResizeObserver(containerRef, (element) => {
		setSize({ width: element.clientWidth || 1, height: element.clientHeight || 1 });
	});

	/** SVG units per screen pixel, so marks and labels keep their size in pixels at every zoom. */
	const unitsPerPixel =
		Math.max(layout.bounds.width / size.width, layout.bounds.height / size.height) / panZoom.scale;
	const showAllLabels = panZoom.scale >= LABELS_ALL_FROM_SCALE;
	const highlighted = useMemo(
		() =>
			selectedId
				? neighbourIds(
						layout.edges.map(({ edge }) => edge),
						selectedId,
					)
				: null,
		[layout, selectedId],
	);

	const labelledIds = useMemo(() => {
		const isDimmed = (node: PlacedNode) =>
			spotlightId !== null
				? node.id !== spotlightId
				: (highlighted !== null || pointedIds !== null) &&
					!highlighted?.has(node.id) &&
					!pointedIds?.has(node.id);
		const candidates = [];
		for (const node of layout.nodes) {
			if (isDimmed(node)) {
				continue;
			}
			const matchesSearch = pointedIds?.has(node.id) ?? false;
			const share = paint.colorMode === 'usage' ? usageShare(usageOf(node, paint.signal), paint.maxUsage) : 0;
			const isNotable =
				showAllLabels ||
				node.degree >= LABEL_MIN_DEGREE ||
				share > 0.5 ||
				(highlighted?.has(node.id) ?? false) ||
				matchesSearch ||
				node.id === spotlightId;
			if (!isNotable) {
				continue;
			}
			const priority =
				(node.id === spotlightId ? 2000 : 0) +
				(node.id === selectedId ? 1000 : 0) +
				(matchesSearch ? 500 : 0) +
				(highlighted?.has(node.id) ? 300 : 0) +
				share * 100 +
				node.degree;
			candidates.push({
				...node,
				radius: paintNode(node, node.degree, paint).radius,
				priority,
			});
		}
		return pickLabels(candidates, unitsPerPixel);
	}, [layout, paint, highlighted, pointedIds, spotlightId, selectedId, showAllLabels, unitsPerPixel]);

	const handleHoverNode = useCallback((node: PlacedNode, event: PointerEvent<SVGGElement>) => {
		const bounds = containerRef.current?.getBoundingClientRect();
		if (bounds) {
			setHoveredRef.current({ node, left: event.clientX - bounds.left, top: event.clientY - bounds.top });
		}
	}, []);

	const handleLeaveNode = useCallback(() => {
		setHoveredRef.current(null);
	}, []);

	return (
		<div
			ref={containerRef}
			className='relative min-w-0 flex-1 overflow-hidden bg-background'
			style={{
				backgroundImage: 'radial-gradient(circle, var(--border) 1px, transparent 1.2px)',
				backgroundSize: '20px 20px',
			}}
		>
			<svg
				className='absolute inset-0 size-full cursor-grab touch-none select-none active:cursor-grabbing'
				viewBox={`${layout.bounds.x} ${layout.bounds.y} ${layout.bounds.width} ${layout.bounds.height}`}
				onClick={() => {
					if (!wasDragged()) {
						onSelect(null);
					}
				}}
				{...handlers}
			>
				<g transform={`translate(${panZoom.x} ${panZoom.y}) scale(${panZoom.scale})`}>
					<GraphEdgesLayer
						edges={layout.edges}
						highlighted={highlighted}
						pointedIds={pointedIds}
						spotlightId={spotlightId}
						selectedId={selectedId}
					/>
					<GraphNodesLayer
						nodes={layout.nodes}
						paint={paint}
						highlighted={highlighted}
						pointedIds={pointedIds}
						spotlightId={spotlightId}
						selectedId={selectedId}
						labelledIds={labelledIds}
						unitsPerPixel={unitsPerPixel}
						onHoverNode={handleHoverNode}
						onLeaveNode={handleLeaveNode}
						onSelect={onSelect}
					/>
				</g>
			</svg>
			<GraphHoverTooltip registerSetter={setHoveredRef} paint={paint} />
			<div className='pointer-events-none absolute inset-x-3 bottom-3 flex items-end justify-between gap-3'>
				<div className='pointer-events-auto'>{legend}</div>
				<ZoomControls
					onZoomIn={() => zoomBy(ZOOM_STEP)}
					onZoomOut={() => zoomBy(1 / ZOOM_STEP)}
					onFit={reset}
				/>
			</div>
		</div>
	);
}

const GraphEdgesLayer = memo(function GraphEdgesLayer({
	edges,
	highlighted,
	pointedIds,
	spotlightId,
	selectedId,
}: {
	edges: GraphLayout['edges'];
	highlighted: Set<string> | null;
	pointedIds: Set<string> | null;
	spotlightId: string | null;
	selectedId: string | null;
}) {
	const focusId = spotlightId ?? selectedId;
	return (
		<>
			{edges.map(({ edge, source, target }) => {
				const isConnected = edge.source === focusId || edge.target === focusId;
				const opacity =
					spotlightId !== null
						? isConnected
							? 0.5
							: 0.03
						: highlighted !== null
							? isConnected
								? 0.7
								: 0.04
							: pointedIds
								? 0.06
								: edge.kind === 'ref'
									? 0.3
									: 0.18;
				return (
					<path
						key={`${edge.source}-${edge.target}-${edge.kind}`}
						d={edgePath(source, target)}
						fill='none'
						stroke='var(--foreground)'
						strokeWidth={isConnected ? 1.4 : 1}
						strokeDasharray={EDGE_DASHES[edge.kind]}
						vectorEffect='non-scaling-stroke'
						opacity={opacity}
					/>
				);
			})}
		</>
	);
});

const GraphNodesLayer = memo(function GraphNodesLayer({
	nodes,
	paint,
	highlighted,
	pointedIds,
	spotlightId,
	selectedId,
	labelledIds,
	unitsPerPixel,
	onHoverNode,
	onLeaveNode,
	onSelect,
}: {
	nodes: PlacedNode[];
	paint: NodePaint;
	highlighted: Set<string> | null;
	pointedIds: Set<string> | null;
	spotlightId: string | null;
	selectedId: string | null;
	labelledIds: Set<string>;
	unitsPerPixel: number;
	onHoverNode: (node: PlacedNode, event: PointerEvent<SVGGElement>) => void;
	onLeaveNode: () => void;
	onSelect: (nodeId: string | null) => void;
}) {
	return (
		<>
			{nodes.map((node) => {
				const { radius, fill, stroke, dash } = paintNode(node, node.degree, paint);
				const isSelected = node.id === selectedId;
				const matchesSearch = pointedIds?.has(node.id) ?? false;
				const isDimmed =
					spotlightId !== null
						? node.id !== spotlightId
						: (highlighted !== null || pointedIds !== null) &&
							!highlighted?.has(node.id) &&
							!pointedIds?.has(node.id);
				const isProminent =
					isSelected || node.id === spotlightId || matchesSearch || radius > NODE_RADIUS_PX.min + 4;
				return (
					<g
						key={node.id}
						transform={`translate(${node.x} ${node.y}) scale(${unitsPerPixel})`}
						className='cursor-pointer'
						style={{
							opacity: isDimmed ? 0.12 : node.ignored ? 0.45 : 1,
							transition: 'opacity 150ms ease-out',
						}}
						onPointerEnter={(event) => onHoverNode(node, event)}
						onPointerLeave={onLeaveNode}
						onClick={(event) => {
							event.stopPropagation();
							onSelect(node.id);
						}}
					>
						<circle r={radius + 6} fill='transparent' />
						{node.id === spotlightId && (
							<>
								<circle r={radius + 14} fill='var(--foreground)' opacity={0.08} />
								<circle r={radius + 5} fill='none' stroke='var(--foreground)' strokeWidth={2} />
							</>
						)}
						{isSelected && (
							<circle r={radius + 4} fill='none' stroke='var(--foreground)' strokeWidth={1.5} />
						)}
						{node.type === 'folder' ? (
							<rect
								x={-radius}
								y={-radius}
								width={radius * 2}
								height={radius * 2}
								rx={2.5}
								fill={fill}
								stroke={stroke}
								strokeWidth={1.5}
							/>
						) : (
							<circle r={radius} fill={fill} stroke={stroke} strokeWidth={1.5} strokeDasharray={dash} />
						)}
						{labelledIds.has(node.id) && (
							<text
								x={radius + 5}
								y={LABEL_SIZE_PX * 0.35}
								fontSize={LABEL_SIZE_PX}
								fontWeight={isProminent ? 500 : 400}
								fill={isProminent ? 'var(--foreground)' : 'var(--muted-foreground)'}
								stroke='var(--background)'
								strokeWidth={3}
								paintOrder='stroke'
								className='pointer-events-none'
							>
								{node.label}
							</text>
						)}
					</g>
				);
			})}
		</>
	);
});

function GraphHoverTooltip({
	registerSetter,
	paint,
}: {
	registerSetter: React.MutableRefObject<(next: HoveredNode | null) => void>;
	paint: NodePaint;
}) {
	const [hovered, setHovered] = useState<HoveredNode | null>(null);
	registerSetter.current = setHovered;
	if (!hovered) {
		return null;
	}
	return <NodeTooltip hovered={hovered} paint={paint} />;
}

function NodeTooltip({ hovered, paint }: { hovered: HoveredNode; paint: NodePaint }) {
	const { node } = hovered;
	const usage = usageOf(node, paint.signal);
	return (
		<div
			className='pointer-events-none absolute z-10 max-w-64 -translate-x-1/2 -translate-y-full rounded-md border bg-popover px-2.5 py-1.5 text-xs text-popover-foreground shadow-md'
			style={{ left: hovered.left, top: hovered.top - 12 }}
		>
			<p className='truncate font-medium'>{node.label}</p>
			<p className='text-muted-foreground'>
				{describeKind(node)} · {node.degree} {node.degree === 1 ? 'link' : 'links'}
			</p>
			{paint.colorMode === 'usage' && (
				<p className='text-muted-foreground tabular-nums'>
					{usage ? `${usage} ${signalUnit(paint.signal, usage)}` : 'Never touched'}
				</p>
			)}
		</div>
	);
}

function GraphLegend({
	lens,
	paint,
	usageWindowDays,
	onSignalChange,
	groupCounts,
	hiddenGroups,
	onToggleGroup,
	onIsolateGroup,
}: {
	lens: ContextGraphLens;
	paint: NodePaint;
	usageWindowDays: number;
	onSignalChange: (signal: ContextGraphUsageSignal) => void;
	groupCounts: Record<GraphNodeGroup, number>;
	hiddenGroups: GraphNodeGroup[];
	onToggleGroup: (group: GraphNodeGroup) => void;
	onIsolateGroup: (group: GraphNodeGroup, sectionGroups: readonly GraphNodeGroup[]) => void;
}) {
	const ramp = [0, 0.25, 0.5, 0.75, 1].map((share) => usageColor(share, paint.isDark));
	const kinds: Array<ContextGraphNode['type']> =
		lens === 'tables' ? ['table'] : lens === 'files' ? ['file', 'folder'] : ['table', 'file', 'folder'];

	return (
		<div className='flex w-52 flex-col gap-2 rounded-lg border bg-background/90 p-2.5 text-[11px] text-muted-foreground shadow-sm backdrop-blur'>
			{paint.colorMode === 'usage' ? (
				<div className='flex flex-col gap-1.5'>
					<Select
						value={paint.signal}
						onValueChange={(value) => onSignalChange(value as ContextGraphUsageSignal)}
					>
						<SelectTrigger
							size='sm'
							className='-ml-2 h-6 w-fit border-none px-2 text-xs font-medium shadow-none'
						>
							<SelectValue />
						</SelectTrigger>
						<SelectContent>
							{SIGNAL_OPTIONS.map((option) => (
								<SelectItem key={option.value} value={option.value}>
									{option.label}
								</SelectItem>
							))}
						</SelectContent>
					</Select>
					<div
						className='h-1.5 rounded-full'
						style={{ background: `linear-gradient(90deg, ${ramp.join(', ')})` }}
					/>
					<div className='flex justify-between tabular-nums'>
						<span>1</span>
						<span>last {usageWindowDays} days</span>
						<span>{paint.maxUsage}</span>
					</div>
					<LegendRow
						mark={<circle cx={6} cy={6} r={3} fill='var(--background)' stroke='var(--muted-foreground)' />}
						label='Never touched'
					/>
				</div>
			) : (
				<div className='flex flex-col gap-1'>
					{kinds.map((kind) => (
						<LegendRow
							key={kind}
							mark={<circle cx={6} cy={6} r={4.5} fill={nodeKindColor(kind, paint.isDark)} />}
							label={describeKind({ type: kind } as ContextGraphNode)}
						/>
					))}
				</div>
			)}
			{LEGEND_SECTIONS.filter((section) => section.lenses.includes(lens)).map((section) => (
				<div key={section.title} className='flex flex-col gap-1 border-t pt-2'>
					<span className='font-medium text-foreground'>{section.title}</span>
					{section.groups.map((group) => (
						<NodeGroupToggle
							key={group}
							group={group}
							count={groupCounts[group]}
							paint={paint}
							isHidden={hiddenGroups.includes(group)}
							onToggle={() => onToggleGroup(group)}
							onIsolate={() => onIsolateGroup(group, section.groups)}
						/>
					))}
				</div>
			))}
			<div className='flex flex-col gap-1 border-t pt-2'>
				{LENS_EDGE_KEYS[lens].map((key) => (
					<LegendRow
						key={key.label}
						mark={
							<line
								x1={0}
								y1={6}
								x2={12}
								y2={6}
								stroke='var(--foreground)'
								strokeOpacity={0.5}
								strokeDasharray={key.dash}
							/>
						}
						label={key.label}
					/>
				))}
			</div>
		</div>
	);
}

/**
 * A group of nodes with how many, which hides or shows them when clicked. A double click shows only this group of its
 * section, and the next one shows them all again; its first click toggles the group, which the isolation then overrides.
 */
function NodeGroupToggle({
	group,
	count,
	paint,
	isHidden,
	onToggle,
	onIsolate,
}: {
	group: GraphNodeGroup;
	count: number;
	paint: NodePaint;
	isHidden: boolean;
	onToggle: () => void;
	onIsolate: () => void;
}) {
	const Icon = isHidden ? EyeOff : Eye;
	const sample = sampleNode(group);
	const { fill, stroke, dash } = paintNode(sample, 0, { ...paint, maxUsage: usageOf(sample, paint.signal) });
	return (
		<button
			type='button'
			aria-pressed={!isHidden}
			title={`${isHidden ? 'Show' : 'Hide'} them, or double-click to show only them`}
			onClick={(event) => {
				if (event.detail === 2) {
					onIsolate();
				} else if (event.detail <= 1) {
					onToggle();
				}
			}}
			className='group -mx-1 flex cursor-pointer items-center gap-2 rounded px-1 text-left hover:bg-muted hover:text-foreground'
		>
			<svg
				width={12}
				height={12}
				className={cn('shrink-0 overflow-visible', isHidden && 'opacity-40')}
				aria-hidden
			>
				<circle cx={6} cy={6} r={4.5} fill={fill} stroke={stroke} strokeWidth={1.5} strokeDasharray={dash} />
			</svg>
			<span className={cn('min-w-0 flex-1 truncate', isHidden && 'line-through opacity-60')}>
				{NODE_GROUP_LABELS[group]}
			</span>
			<span className='tabular-nums group-hover:hidden'>{count}</span>
			<Icon className='hidden size-3 shrink-0 group-hover:block' />
		</button>
	);
}

function LegendRow({ mark, label }: { mark: ReactNode; label: string }) {
	return (
		<div className='flex items-center gap-2'>
			<svg width={12} height={12} className='shrink-0 overflow-visible' aria-hidden>
				{mark}
			</svg>
			<span>{label}</span>
		</div>
	);
}

function ZoomControls({
	onZoomIn,
	onZoomOut,
	onFit,
}: {
	onZoomIn: () => void;
	onZoomOut: () => void;
	onFit: () => void;
}) {
	const buttons = [
		{ label: 'Zoom in', icon: Plus, onClick: onZoomIn },
		{ label: 'Zoom out', icon: Minus, onClick: onZoomOut },
		{ label: 'Fit to screen', icon: Maximize2, onClick: onFit },
	];
	return (
		<div className='pointer-events-auto flex flex-col overflow-hidden rounded-lg border bg-background/90 shadow-sm backdrop-blur'>
			{buttons.map(({ label, icon: Icon, onClick }) => (
				<button
					key={label}
					type='button'
					aria-label={label}
					title={label}
					onClick={onClick}
					className='flex size-7 cursor-pointer items-center justify-center text-muted-foreground transition-colors not-first:border-t hover:bg-muted hover:text-foreground'
				>
					<Icon className='size-3.5' />
				</button>
			))}
		</div>
	);
}

function GraphOverview({
	nodes,
	edgeCount,
	paint,
	builtAt,
	usageWindowDays,
	onSelect,
}: {
	nodes: ContextGraphNode[];
	edgeCount: number;
	paint: NodePaint;
	builtAt: Date | string | null;
	usageWindowDays: number;
	onSelect: (nodeId: string) => void;
}) {
	const [isUntouchedExpanded, setIsUntouchedExpanded] = useState(false);
	const ranked = nodes
		.filter((node) => usageOf(node, paint.signal) > 0)
		.sort((left, right) => usageOf(right, paint.signal) - usageOf(left, paint.signal));
	const untouched = nodes.filter(
		(node) => !usageOf(node, paint.signal) && !node.ignored && (node.type !== 'table' || node.synced),
	);
	const maxUsage = ranked.length ? usageOf(ranked[0], paint.signal) : 0;
	const shownUntouched = isUntouchedExpanded ? untouched : untouched.slice(0, UNTOUCHED_PREVIEW);

	return (
		<div className='flex flex-col gap-5 p-4'>
			<div className='grid grid-cols-3 gap-2'>
				<StatTile value={nodes.length} label='nodes' />
				<StatTile value={edgeCount} label='links' />
				<StatTile value={untouched.length} label='untouched' />
			</div>
			<InspectorSection title='Most used'>
				{ranked.length === 0 ? (
					<p className='px-2 text-xs text-muted-foreground'>
						No tool call in the last {usageWindowDays} days.
					</p>
				) : (
					ranked
						.slice(0, MOST_USED_LIMIT)
						.map((node) => (
							<NodeRow
								key={node.id}
								node={node}
								paint={paint}
								onSelect={onSelect}
								trailing={<UsageBar value={usageOf(node, paint.signal)} max={maxUsage} paint={paint} />}
							/>
						))
				)}
			</InspectorSection>
			{untouched.length > 0 && (
				<InspectorSection title={`Never touched · ${untouched.length}`}>
					{shownUntouched.map((node) => (
						<NodeRow key={node.id} node={node} paint={paint} onSelect={onSelect} isMuted />
					))}
					{untouched.length > UNTOUCHED_PREVIEW && (
						<button
							type='button'
							onClick={() => setIsUntouchedExpanded(!isUntouchedExpanded)}
							className='mt-1 cursor-pointer self-start px-2 text-xs text-muted-foreground hover:text-foreground'
						>
							{isUntouchedExpanded ? 'Show less' : `Show ${untouched.length - UNTOUCHED_PREVIEW} more`}
						</button>
					)}
				</InspectorSection>
			)}
			<p className='text-[11px] leading-relaxed text-muted-foreground'>
				Usage counts the agent’s tool calls in users’ chats over the last {usageWindowDays} days.
				{builtAt && ` Mapped ${formatTime(builtAt)}, and again whenever the context changes.`}
			</p>
		</div>
	);
}

function NodeInspector({
	node,
	graph,
	nodesById,
	paint,
	onSelect,
	onClose,
	onOpenFile,
}: {
	node: ContextGraphNode;
	graph: ContextGraphData;
	nodesById: Map<string, ContextGraphNode>;
	paint: NodePaint;
	onSelect: (nodeId: string) => void;
	onClose: () => void;
	onOpenFile: (path: string) => void;
}) {
	const outgoing = graph.edges.filter((edge) => edge.source === node.id);
	const incoming = graph.edges.filter((edge) => edge.target === node.id);
	const usage = Object.entries(node.usage ?? {}).filter(([signal, count]) => count && signal !== 'chats');
	const tags = [
		node.type === 'table' && NODE_GROUP_LABELS[nodeGroup(node)],
		node.dbt && 'dbt model',
		node.ignored && 'Hidden by .naoignore',
	].filter((tag): tag is string => Boolean(tag));

	return (
		<div className='flex flex-col gap-5 p-4'>
			<div className='flex items-start gap-2.5'>
				<KindTile node={node} paint={paint} />
				<div className='min-w-0 flex-1'>
					<h3 className='truncate text-sm font-medium' title={node.label}>
						{node.label}
					</h3>
					<p className='truncate text-xs text-muted-foreground' title={node.path ?? undefined}>
						{node.path ?? describeKind(node)}
					</p>
					{node.type === 'file' && node.path && (
						<button
							type='button'
							onClick={() => onOpenFile(node.path!)}
							className='mt-1.5 cursor-pointer text-xs font-medium text-foreground/80 hover:text-foreground hover:underline'
						>
							Open file →
						</button>
					)}
				</div>
				<button
					type='button'
					aria-label='Close'
					onClick={onClose}
					className='flex size-6 shrink-0 cursor-pointer items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground'
				>
					<X className='size-3.5' />
				</button>
			</div>
			{tags.length > 0 && (
				<div className='flex flex-wrap items-center gap-1.5'>
					{tags.map((tag) => (
						<span key={tag} className='rounded-full bg-muted px-2 py-0.5 text-[11px] text-muted-foreground'>
							{tag}
						</span>
					))}
				</div>
			)}
			<InspectorSection title={`Usage · ${node.usage?.chats ?? 0} chats`}>
				{usage.length ? (
					<div className='grid grid-cols-3 gap-2 px-2'>
						{usage.map(([signal, count]) => (
							<StatTile key={signal} value={count ?? 0} label={signal} />
						))}
					</div>
				) : (
					<p className='px-2 text-xs text-muted-foreground'>Not touched by the agent lately.</p>
				)}
			</InspectorSection>
			<LinkList
				title='Links to'
				edges={outgoing}
				otherEnd={(edge) => edge.target}
				nodesById={nodesById}
				paint={paint}
				onSelect={onSelect}
			/>
			<LinkList
				title='Linked from'
				edges={incoming}
				otherEnd={(edge) => edge.source}
				nodesById={nodesById}
				paint={paint}
				onSelect={onSelect}
			/>
		</div>
	);
}

function LinkList({
	title,
	edges,
	otherEnd,
	nodesById,
	paint,
	onSelect,
}: {
	title: string;
	edges: ContextGraphEdge[];
	otherEnd: (edge: ContextGraphEdge) => string;
	nodesById: Map<string, ContextGraphNode>;
	paint: NodePaint;
	onSelect: (nodeId: string) => void;
}) {
	if (!edges.length) {
		return null;
	}
	return (
		<InspectorSection title={`${title} · ${edges.length}`}>
			{edges.map((edge) => {
				const other = nodesById.get(otherEnd(edge));
				return other ? (
					<NodeRow
						key={`${other.id}-${edge.kind}`}
						node={other}
						paint={paint}
						onSelect={onSelect}
						title={[EDGE_HELP[edge.kind], edge.evidence].filter(Boolean).join(' · ')}
						trailing={<span className='text-[11px] text-muted-foreground'>{EDGE_LABELS[edge.kind]}</span>}
					/>
				) : null;
			})}
		</InspectorSection>
	);
}

function InspectorSection({ title, children }: { title: string; children: ReactNode }) {
	return (
		<section className='flex flex-col'>
			<h4 className='mb-1.5 text-xs font-medium text-muted-foreground'>{title}</h4>
			<div className='-mx-2 flex flex-col'>{children}</div>
		</section>
	);
}

function NodeRow({
	node,
	paint,
	onSelect,
	trailing,
	title,
	isMuted = false,
}: {
	node: ContextGraphNode;
	paint: NodePaint;
	onSelect: (nodeId: string) => void;
	trailing?: ReactNode;
	title?: string;
	isMuted?: boolean;
}) {
	const Icon = node.skillName ? Hammer : KIND_ICONS[node.type];
	const spotlight = useContext(SpotlightContext);
	return (
		<button
			type='button'
			title={title ?? node.path ?? node.label}
			onClick={() => onSelect(node.id)}
			onPointerEnter={() => spotlight(node.id)}
			onPointerLeave={() => spotlight(null)}
			onFocus={() => spotlight(node.id)}
			onBlur={() => spotlight(null)}
			className={cn(
				'flex h-7 w-full cursor-pointer items-center gap-2 rounded-md px-2 text-left text-[13px] transition-colors hover:bg-muted/60',
				isMuted ? 'text-foreground/70' : 'text-foreground',
			)}
		>
			<Icon className='size-3.5 shrink-0' style={{ color: nodeKindColor(node.type, paint.isDark) }} />
			<span className='min-w-0 flex-1 truncate'>{node.label}</span>
			{trailing}
		</button>
	);
}

function UsageBar({ value, max, paint }: { value: number; max: number; paint: NodePaint }) {
	return (
		<span className='flex shrink-0 items-center gap-2'>
			<span className='h-1.5 w-12 overflow-hidden rounded-full bg-muted'>
				<span
					className='block h-full rounded-full'
					style={{ width: `${(value / (max || 1)) * 100}%`, background: usageColor(0.75, paint.isDark) }}
				/>
			</span>
			<span className='w-8 text-right text-xs tabular-nums text-muted-foreground'>{value}</span>
		</span>
	);
}

function StatTile({ value, label }: { value: number; label: string }) {
	return (
		<div className='flex flex-col rounded-md bg-muted/50 px-2.5 py-2'>
			<span className='text-base font-medium tabular-nums'>{value}</span>
			<span className='text-[11px] text-muted-foreground'>{label}</span>
		</div>
	);
}

function KindTile({ node, paint }: { node: ContextGraphNode; paint: NodePaint }) {
	const Icon = node.skillName ? Hammer : KIND_ICONS[node.type];
	const color = nodeKindColor(node.type, paint.isDark);
	return (
		<span
			className='flex size-8 shrink-0 items-center justify-center rounded-md'
			style={{ background: `color-mix(in oklab, ${color} 14%, transparent)` }}
		>
			<Icon className='size-4' style={{ color }} />
		</span>
	);
}

/** A bar above the graph saying what the chat highlighted, which the user can clear. */
function HighlightBar({ caption, count, onClear }: { caption: string | null; count: number; onClear: () => void }) {
	return (
		<div className='flex h-8 shrink-0 items-center gap-2 border-b bg-muted/40 px-3 text-xs'>
			<Sparkles className='size-3.5 shrink-0 text-muted-foreground' />
			<span className='min-w-0 truncate'>{caption ?? 'Highlighted by the chat'}</span>
			<span className='shrink-0 text-muted-foreground tabular-nums'>
				{count} {count === 1 ? 'node' : 'nodes'}
			</span>
			<button
				type='button'
				onClick={onClear}
				className='ml-auto cursor-pointer text-muted-foreground hover:text-foreground'
			>
				Clear
			</button>
		</div>
	);
}

/** The nodes the chat highlighted and those the search matches, or null when neither points at any. */
function pointAt(nodes: ContextGraphNode[], highlightedIds: string[], search: string): Set<string> | null {
	if (!search && highlightedIds.length === 0) {
		return null;
	}
	const matches = search ? nodes.filter((node) => (node.path ?? node.label).toLowerCase().includes(search)) : [];
	return new Set([...highlightedIds, ...matches.map((node) => node.id)]);
}

function describeKind(node: Pick<ContextGraphNode, 'type'>): string {
	return node.type === 'table' ? 'Table' : node.type === 'folder' ? 'Folder' : 'File';
}

function signalUnit(signal: ContextGraphUsageSignal, count: number): string {
	const unit = signal === 'chats' ? 'chat' : 'tool call';
	return count === 1 ? unit : `${unit}s`;
}

function formatTime(value: Date | string): string {
	return new Date(value).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
}

/**
 * Drag to move the graph, and scroll, double tap or use the buttons to zoom, in the coordinates of the SVG viewBox.
 * A double tap zooms in on the point tapped, and out with Shift held.
 */
function usePanZoom(layout: GraphLayout) {
	const [panZoom, setPanZoom] = useState<PanZoom>({ x: 0, y: 0, scale: 1 });
	const [layoutOfPanZoom, setLayoutOfPanZoom] = useState(layout);
	const dragRef = useRef<{ pointerX: number; pointerY: number; moved: boolean } | null>(null);
	const lastDragMovedRef = useRef(false);

	if (layoutOfPanZoom !== layout) {
		setLayoutOfPanZoom(layout);
		setPanZoom({ x: 0, y: 0, scale: 1 });
	}

	const zoomAround = (point: { x: number; y: number }, factor: number) =>
		setPanZoom((current) => {
			const scale = Math.min(10, Math.max(0.3, current.scale * factor));
			const ratio = scale / current.scale;
			return { scale, x: point.x - (point.x - current.x) * ratio, y: point.y - (point.y - current.y) * ratio };
		});

	const toViewBox = (svg: SVGSVGElement, clientX: number, clientY: number) => {
		const point = new DOMPoint(clientX, clientY).matrixTransform(svg.getScreenCTM()?.inverse());
		return { x: point.x, y: point.y };
	};

	const handlers = {
		onDoubleClick: (event: MouseEvent<SVGSVGElement>) => {
			const factor = event.shiftKey ? 1 / DOUBLE_TAP_ZOOM : DOUBLE_TAP_ZOOM;
			zoomAround(toViewBox(event.currentTarget, event.clientX, event.clientY), factor);
		},
		onWheel: (event: WheelEvent<SVGSVGElement>) => {
			zoomAround(toViewBox(event.currentTarget, event.clientX, event.clientY), Math.exp(-event.deltaY * 0.0015));
		},
		onPointerDown: (event: PointerEvent<SVGSVGElement>) => {
			const point = toViewBox(event.currentTarget, event.clientX, event.clientY);
			dragRef.current = { pointerX: point.x, pointerY: point.y, moved: false };
		},
		onPointerMove: (event: PointerEvent<SVGSVGElement>) => {
			const drag = dragRef.current;
			if (!drag || event.buttons !== 1) {
				return;
			}
			const point = toViewBox(event.currentTarget, event.clientX, event.clientY);
			const deltaX = point.x - drag.pointerX;
			const deltaY = point.y - drag.pointerY;
			drag.pointerX = point.x;
			drag.pointerY = point.y;
			drag.moved = true;
			setPanZoom((current) => ({ ...current, x: current.x + deltaX, y: current.y + deltaY }));
		},
		onPointerUp: () => {
			lastDragMovedRef.current = dragRef.current?.moved ?? false;
			dragRef.current = null;
		},
	};
	const center = {
		x: layout.bounds.x + layout.bounds.width / 2,
		y: layout.bounds.y + layout.bounds.height / 2,
	};
	return {
		panZoom,
		handlers,
		wasDragged: () => lastDragMovedRef.current,
		zoomBy: (factor: number) => zoomAround(center, factor),
		reset: () => setPanZoom({ x: 0, y: 0, scale: 1 }),
	};
}

function countNodeGroups(nodes: ContextGraphNode[]): Record<GraphNodeGroup, number> {
	const counts: Record<GraphNodeGroup, number> = { context: 0, queried: 0, app: 0, dbt: 0, touched: 0, untouched: 0 };
	for (const node of nodes) {
		counts[nodeGroup(node)] += 1;
	}
	return counts;
}

/** A node of a group as the graph paints it, touched once by every kind of tool call when used, for the legend. */
function sampleNode(group: GraphNodeGroup): ContextGraphNode {
	const isTable = (TABLE_GROUPS as readonly GraphNodeGroup[]).includes(group);
	return {
		id: `legend:${group}`,
		type: isTable ? 'table' : 'file',
		label: group,
		group: 'other',
		synced: group === 'context',
		appView: group === 'app',
		usage: group === 'dbt' || group === 'untouched' ? undefined : SAMPLE_USAGE,
	};
}

/** Shows only one group of a legend section, or every group of it again when that group is already the only one. */
/** The nodes pointed at that the lens hides, sorted so the layout reruns only when they change. */
function hiddenIdsOf(shownNodes: ContextGraphNode[], pointedIds: string[]): string[] {
	const shownIds = new Set(shownNodes.map((node) => node.id));
	return [...new Set(pointedIds.filter((nodeId) => !shownIds.has(nodeId)))].sort();
}

function isolateLegendGroup(
	hidden: GraphNodeGroup[],
	group: GraphNodeGroup,
	sectionGroups: readonly GraphNodeGroup[],
): GraphNodeGroup[] {
	const others = sectionGroups.filter((other) => other !== group);
	const outsideSection = hidden.filter((other) => !sectionGroups.includes(other));
	const isAlreadyAlone = others.every((other) => hidden.includes(other));
	return isAlreadyAlone ? outsideSection : [...outsideSection, ...others];
}
