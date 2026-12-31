import type { ChartType } from './chart-types';
import type { ColumnConditionalFormats } from './conditional-formatting';
import type { KeydownSnapshot, Shortcut } from './keyboard-shortcut';
import type { MapFeatureCollection } from './map';
import type { StoryModel, StoryModelRequest, StoryModelResult } from './story-models';
import type { StoryQueryFilters, StoryQueryInputs } from './story-query-inputs';
import type { StoryTheme } from './story-theme';
import type { displayChart } from './tools';
import type { StoryBlockReference, StoryCitationIntent } from './types';

/** Bare specifiers a story may import. Everything else is rejected at build time. */
export const STORY_APP_ALLOWED_IMPORTS = [
	'react',
	'react/jsx-runtime',
	'react-dom',
	'react-dom/client',
	'recharts',
	'lucide-react',
	'leaflet',
	'react-leaflet',
	'@nao/story-kit',
] as const;

export type StoryAppAllowedImport = (typeof STORY_APP_ALLOWED_IMPORTS)[number];

export const STORY_APP_MANIFEST_PATH = 'nao.json';

export const STORY_APP_ENTRY_CANDIDATES = ['app.jsx', 'app.tsx', 'app.js', 'app.ts'] as const;

export const STORY_APP_KINDS = ['react', 'html'] as const;

export type StoryAppKind = (typeof STORY_APP_KINDS)[number];

export type StoryApp = { kind: 'react'; bundle: string } | { kind: 'html'; bundle: string; pageShell: string };

export const isHtmlStoryEntry = (path: string): boolean => {
	return /\.html$/i.test(path);
};

export const STORY_DOCUMENT_SLOTS = { head: '<!--nao:head-->', body: '<!--nao:body-->' } as const;

export const STORY_HTML_API_GLOBAL = 'nao';

export interface StoryHtmlApi {
	query(queryId: string, options?: StoryQueryRequestOptions): Promise<StoryQueryResult>;
	sql(sql: string, options?: StorySqlRequestOptions): Promise<StoryQueryResult>;
	/** The models the viewer can call, e.g. the project's LLMs. */
	models(): Promise<StoryModel[]>;
	model(request: StoryModelRequest, options?: { fresh?: boolean }): Promise<StoryModelResult>;
	querySql(queryId: string): Promise<string>;
	narratives(): Promise<StoryNarratives>;
	mapBoundary(key: string): Promise<StoryMapBoundary>;
	image(src: string): Promise<string>;
	theme(): StoryTheme | null;
	onTheme(listener: (theme: StoryTheme) => void): () => void;
	isExport(): boolean;
	isPrint(): boolean;
	state: StoryHtmlStateApi;
	sharedState: StoryHtmlStateApi;
}

export interface StoryQueryRequestOptions extends StoryQueryInputs {
	fresh?: boolean;
}

export interface StorySqlRequestOptions {
	databaseId?: string;
	filters?: StoryQueryFilters;
	fresh?: boolean;
}

/**
 * SQL a story runs itself, as its viewer: read-only and limited to what nao lets that viewer query.
 * Its `{% filter %}` blocks render with `filters`, quoted on the server like those of saved queries.
 */
export interface StorySqlRequest {
	sql: string;
	databaseId?: string;
	filters?: StoryQueryFilters;
}

export interface StoryHtmlStateApi {
	get(key: string): unknown;
	set(key: string, value: unknown): void;
}

export const MAX_STORY_BUNDLE_BYTES = 2 * 1024 * 1024;

export const isAllowedStoryImport = (specifier: string): specifier is StoryAppAllowedImport => {
	return (STORY_APP_ALLOWED_IMPORTS as readonly string[]).includes(specifier);
};

/** Module the frame's bootstrap uses to mount the app and talk to the host; stories cannot import it. */
export const STORY_HOST_MODULE = '@nao/story-host';

export const STORY_RUNTIME_PATH = '/story-runtime';

export const STORY_FRAME_ORIGIN = 'null';

export const STORY_FRAME_CORS_HEADERS = {
	'Access-Control-Allow-Origin': STORY_FRAME_ORIGIN,
	'Access-Control-Allow-Private-Network': 'true',
} as const;

/** Bare specifier → file name (without extension) under `STORY_RUNTIME_PATH`. Every import map entry comes from here. */
export const STORY_RUNTIME_MODULES: Record<StoryAppAllowedImport | typeof STORY_HOST_MODULE, string> = {
	react: 'react',
	'react/jsx-runtime': 'react-jsx-runtime',
	'react-dom': 'react-dom',
	'react-dom/client': 'react-dom-client',
	recharts: 'recharts',
	'lucide-react': 'lucide-react',
	leaflet: 'leaflet',
	'react-leaflet': 'react-leaflet',
	'@nao/story-kit': 'story-kit',
	[STORY_HOST_MODULE]: 'story-host',
};

export type CustomStoryViewerAccess = { kind: 'sharedChat'; shareId: string } | { kind: 'replay'; chatId: string };

export const STORY_QUERY_ACCESS_DENIED_MESSAGE = 'Query data is unavailable with your current access.';
export const STORY_OFFLINE_QUERY_MESSAGE =
	'This copy of the story only holds the rows it was saved with: open it in nao to filter or query them.';

export interface StoryQueryResult {
	columns: string[];
	data: unknown[];
	accessDenied?: true;
}

/** Narrative id → text regenerated from the latest data */
export type StoryNarratives = Record<string, string>;

export interface StoryMapBoundary {
	geojson: MapFeatureCollection;
	joinProperties: string[];
}

/** Boundary keys a story's sources load, found by name so a downloaded story carries only the sets it uses. */
const STORY_MAP_BOUNDARY_CALL_PATTERN = /\b(?:useMapBoundary|mapBoundary)\s*\(\s*(['"`])([a-z0-9_]+)\1/g;

export const extractStoryMapBoundaryKeys = (sources: string[]): string[] => {
	const keys = new Set<string>();
	for (const source of sources) {
		for (const match of source.matchAll(STORY_MAP_BOUNDARY_CALL_PATTERN)) {
			keys.add(match[2]);
		}
	}
	return [...keys];
};

const STORY_MAP_BOUNDARY_LOAD_PATTERN = /\b(?:useMapBoundary|mapBoundary)\s*\(/;

/** A story may pass a boundary key through a variable, so any quoted key in a story that loads boundaries counts. */
export const storyNamesMapBoundary = (sources: string[], key: string): boolean => {
	return (
		sources.some((source) => STORY_MAP_BOUNDARY_LOAD_PATTERN.test(source)) &&
		sources.some((source) => ["'", '"', '`'].some((quote) => source.includes(`${quote}${key}${quote}`)))
	);
};

/** The boundary sets a downloaded story may carry in total, leaving room for the rest of a download capped at 24 MB. */
export const MAX_STORY_EXPORT_BOUNDARY_BYTES = 12 * 1024 * 1024;

/** Keeps sets in order while they fit the download budget, so a story using several large sets still downloads. */
export const fitMapBoundariesInExport = (
	boundaries: [string, StoryMapBoundary][],
): Record<string, StoryMapBoundary> => {
	const encoder = new TextEncoder();
	let remainingBytes = MAX_STORY_EXPORT_BOUNDARY_BYTES;
	const kept = boundaries.filter(([, boundary]) => {
		const bytes = encoder.encode(JSON.stringify(boundary)).byteLength;
		if (bytes > remainingBytes) {
			return false;
		}
		remainingBytes -= bytes;
		return true;
	});
	return Object.fromEntries(kept);
};

export const STORY_NARRATIVES_REDACT_MISSING_KEY = '__nao_redact_missing_narratives__';

export interface StoryExportData {
	queries: Record<string, StoryQueryResult>;
	/** Rows of the filtered queries and story SQL the viewer saw, by request key, so a download shows the same. */
	requests?: Record<string, StoryQueryResult>;
	/** A thumbnail: a filtered query without matching `requests` shows its saved rows instead of an error. */
	isPreview?: boolean;
	narratives: StoryNarratives;
	state?: StoryStateSnapshot;
	chartPlugins?: Record<string, string>;
	mapBoundaries?: Record<string, StoryMapBoundary>;
	images?: Record<string, string>;
}

/** `user` rows are each viewer's own state; `project` rows are the state every viewer reads and writes together. */
export const STORY_STATE_SCOPES = ['user', 'project'] as const;

export type StoryStateScope = (typeof STORY_STATE_SCOPES)[number];

/** What a custom story saved through `useStoryState`, by key. It outlives versions. */
export type StoryStateValues = Record<string, unknown>;

export interface StoryStateSnapshot {
	shared: StoryStateValues;
	own: StoryStateValues;
}

export interface StoryStateChange {
	key: string;
	value: unknown;
	shared: boolean;
}

export const STORY_STATE_KEY_PATTERN = /^[A-Za-z0-9][\w.:-]{0,99}$/;
export const MAX_STORY_STATE_VALUE_BYTES = 32 * 1024;
export const MAX_STORY_STATE_KEYS = 50;

export const EMPTY_STORY_STATE_SNAPSHOT: StoryStateSnapshot = { shared: {}, own: {} };

/** File under `STORY_RUNTIME_PATH` holding every runtime module in one classic script, for downloaded stories. */
export const STORY_STANDALONE_RUNTIME_FILE = 'standalone.js';

/** Global the standalone runtime fills with each module namespace, keyed by bare specifier. */
export const STORY_STANDALONE_RUNTIME_GLOBAL = '__naoStoryRuntime';

/** Global the PDF renderer sets before a downloaded story boots. */
export const STORY_PRINT_FLAG = '__naoStoryPrint';

/** Set on `<html>` while a printed story lays out a deck: the PDF renderer then prints one slide per page. */
export const STORY_PRINT_SLIDES_ATTRIBUTE = 'data-nao-print-slides';

/** Set on `<html>` to the number of chart plugins still drawing, which the PDF renderer waits for. */
export const STORY_PENDING_CHARTS_ATTRIBUTE = 'data-nao-pending-charts';

/** Set to the printed Canvas dimensions, as `{width}x{height}`. */
export const STORY_PRINT_CANVAS_ATTRIBUTE = 'data-nao-print-canvas';

/** Marks the theme variables so a live swap can rewrite them without changing where they sit in the cascade. */
export const STORY_THEME_STYLE_ID = 'nao-story-theme';

/** Marks the story's own stylesheets, which the kit rebases on a fixed frame (Slides, Canvas). */
export const STORY_STYLE_ATTRIBUTE = 'data-nao-story-style';

/** Container query name of the fixed frames (a Slide, a Canvas surface) the story's own styles are rebased on. */
export const STORY_FRAME_CONTAINER = 'nao-frame';

export const STORY_SLIDE_SIZE = { width: 1280, height: 720 } as const;

export const STORY_KIT_NARRATIVE_COMPONENT = 'Narrative';

export type StoryTableExportFormat = 'csv' | 'xlsx';

export const STORY_KIT_EDITABLE_BLOCKS = ['BarChart', 'LineChart', 'Chart', 'KpiCard', 'DataTable'] as const;

export const STORY_KIT_CHART_BLOCKS = ['BarChart', 'LineChart', 'Chart', 'KpiCard'] as const;

export type StoryKitChartBlock = (typeof STORY_KIT_CHART_BLOCKS)[number];

export type StoryKitEditableBlock = (typeof STORY_KIT_EDITABLE_BLOCKS)[number];

export interface StoryKitBlockRef {
	component: StoryKitEditableBlock;
	props: Record<string, unknown>;
}

export type StoryBlockChartConfig = Omit<displayChart.KpiCardInput, 'chart_type'> & {
	chart_type: ChartType;
};

export interface StoryBlockEditRequest {
	block: StoryKitBlockRef & { component: StoryKitChartBlock };
	config: StoryBlockChartConfig;
	columns: string[];
	rows: Record<string, unknown>[];
}

export interface StoryTableFormatEditRequest {
	block: StoryKitBlockRef & { component: 'DataTable' };
	formats: ColumnConditionalFormats;
	columns: string[];
	rows: Record<string, unknown>[];
}

export interface StoryBlockColors {
	palette: string[];
	resolved: Record<string, string>;
}

export interface StoryBlockEditPayload extends StoryBlockEditRequest {
	colors: StoryBlockColors;
}

/** A block too small for a toolbar asks the host to open its menu, at a point of the frame. */
export interface StoryBlockMenuRequest {
	block: StoryBlockReference;
	anchor: { x: number; y: number };
	columns: string[];
	rows: Record<string, unknown>[];
	edit?: StoryBlockEditPayload;
}

/** A chart plugin saving its settings into the `settings` prop of its block, as a new story version. */
export interface StoryChartSettingsSave {
	block: StoryKitBlockRef & { component: 'Chart' };
	settings: unknown;
}

export interface StoryKitBlockChange {
	component?: StoryKitEditableBlock;
	set: Record<string, unknown>;
	unset: string[];
}

export const isStoryKitEditableBlock = (value: string): value is StoryKitEditableBlock => {
	return (STORY_KIT_EDITABLE_BLOCKS as readonly string[]).includes(value);
};

/** Frame → host. */
export type StoryFrameMessage =
	| { type: 'nao-story:ready' }
	| { type: 'nao-story:query'; requestId: string; queryId: string; fresh?: boolean; inputs?: StoryQueryInputs }
	| ({ type: 'nao-story:sql'; requestId: string; fresh?: boolean } & StorySqlRequest)
	| { type: 'nao-story:models'; requestId: string }
	| { type: 'nao-story:model'; requestId: string; request: StoryModelRequest; fresh?: boolean }
	| { type: 'nao-story:narratives'; requestId: string }
	| { type: 'nao-story:error'; message: string; stack?: string; source?: 'runtime' | 'console' }
	| {
			type: 'nao-story:copy-table';
			columns: string[];
			columnLabels?: Record<string, string>;
			rows: Record<string, unknown>[];
	  }
	| {
			type: 'nao-story:export-table';
			format: StoryTableExportFormat;
			filename: string;
			columns: string[];
			columnLabels?: Record<string, string>;
			rows: Record<string, unknown>[];
	  }
	| ({ type: 'nao-story:edit-block' } & StoryBlockEditPayload)
	| ({ type: 'nao-story:edit-table-format' } & StoryTableFormatEditRequest)
	| ({ type: 'nao-story:save-chart-settings'; requestId: string } & StoryChartSettingsSave)
	| { type: 'nao-story:query-sql'; requestId: string; queryId: string }
	| { type: 'nao-story:chart-plugin'; requestId: string; chartType: string }
	| { type: 'nao-story:map-boundary'; requestId: string; key: string }
	| { type: 'nao-story:image'; requestId: string; src: string }
	| ({ type: 'nao-story:set-state' } & StoryStateChange)
	| { type: 'nao-story:ask-block'; block: StoryBlockReference }
	| ({ type: 'nao-story:block-menu' } & StoryBlockMenuRequest)
	| ({ type: 'nao-story:ask' } & StoryElementAsk)
	| ({ type: 'nao-story:keydown' } & KeydownSnapshot)
	| { type: 'nao-story:open-url'; url: string }
	| { type: 'nao-story:size'; height: number }
	| { type: 'nao-story:drawn' };

export interface StoryElementAsk {
	block: StoryBlockReference;
	text: string;
}

export interface StoryElementCitation extends StoryElementAsk {
	intent: StoryCitationIntent;
}

/** Plain keys the host hands to the story while it holds focus; everything else needs the story focused. */
export const STORY_FORWARDED_KEYS: readonly string[] = ['ArrowLeft', 'ArrowRight', 'PageUp', 'PageDown'];

/** Host → frame. */
export type StoryHostMessage =
	| { type: 'nao-story:query-result'; requestId: string; result: StoryQueryResult }
	| { type: 'nao-story:query-error'; requestId: string; message: string }
	| { type: 'nao-story:query-sql-result'; requestId: string; sqlQuery: string }
	| { type: 'nao-story:query-sql-error'; requestId: string; message: string }
	| { type: 'nao-story:models-result'; requestId: string; models: StoryModel[] }
	| { type: 'nao-story:models-error'; requestId: string; message: string }
	| { type: 'nao-story:model-result'; requestId: string; result: StoryModelResult }
	| { type: 'nao-story:model-error'; requestId: string; message: string }
	| { type: 'nao-story:chart-plugin-result'; requestId: string; source: string }
	| { type: 'nao-story:chart-plugin-error'; requestId: string; message: string }
	| { type: 'nao-story:chart-settings-saved'; requestId: string }
	| { type: 'nao-story:chart-settings-error'; requestId: string; message: string }
	| { type: 'nao-story:map-boundary-result'; requestId: string; boundary: StoryMapBoundary }
	| { type: 'nao-story:map-boundary-error'; requestId: string; message: string }
	| { type: 'nao-story:image-result'; requestId: string; dataUri: string }
	| { type: 'nao-story:image-error'; requestId: string; message: string }
	| { type: 'nao-story:narratives-result'; requestId: string; narratives: StoryNarratives }
	| { type: 'nao-story:editing'; enabled: boolean }
	| { type: 'nao-story:inspector'; enabled: boolean; selectsElements: boolean }
	| ({ type: 'nao-story:highlight' } & StoryElementAsk)
	| { type: 'nao-story:theme'; theme: StoryTheme; css?: string }
	| { type: 'nao-story:shortcuts'; shortcuts: Shortcut[] }
	| ({ type: 'nao-story:keydown' } & KeydownSnapshot);

/**
 * Answers the frame's `ready` once, transferring the MessagePort every later message travels on.
 * The port belongs to the story's document, so a document the story navigates to never receives replies.
 */
export const STORY_CONNECT_MESSAGE = 'nao-story:connect';

export const isStoryConnectMessage = (value: unknown): boolean => {
	return isStoryMessage(value) && value.type === STORY_CONNECT_MESSAGE;
};

/**
 * A random secret the host embeds in the frame document it builds; the frame stamps it on every message,
 * so a document the story navigated to cannot pass for the story.
 */
export const isFromStoryChannel = (value: unknown, channel: string): boolean => {
	return typeof value === 'object' && value !== null && (value as { channel?: unknown }).channel === channel;
};

export const isStoryFrameMessage = (value: unknown): value is StoryFrameMessage => {
	return (
		isStoryMessage(value) &&
		[
			'nao-story:ready',
			'nao-story:query',
			'nao-story:sql',
			'nao-story:models',
			'nao-story:model',
			'nao-story:narratives',
			'nao-story:error',
			'nao-story:copy-table',
			'nao-story:export-table',
			'nao-story:edit-block',
			'nao-story:edit-table-format',
			'nao-story:save-chart-settings',
			'nao-story:query-sql',
			'nao-story:chart-plugin',
			'nao-story:map-boundary',
			'nao-story:image',
			'nao-story:set-state',
			'nao-story:ask-block',
			'nao-story:block-menu',
			'nao-story:ask',
			'nao-story:keydown',
			'nao-story:open-url',
			'nao-story:size',
			'nao-story:drawn',
		].includes(value.type)
	);
};

/** The only links a story may have the host open in a new tab: web pages, never `javascript:`, `data:` or the like. */
export const isStoryLinkUrl = (value: unknown): value is string => {
	if (typeof value !== 'string') {
		return false;
	}
	try {
		const { protocol } = new URL(value);
		return protocol === 'https:' || protocol === 'http:';
	} catch {
		return false;
	}
};

export const isStoryHostMessage = (value: unknown): value is StoryHostMessage => {
	return (
		isStoryMessage(value) &&
		[
			'nao-story:query-result',
			'nao-story:query-error',
			'nao-story:query-sql-result',
			'nao-story:query-sql-error',
			'nao-story:models-result',
			'nao-story:models-error',
			'nao-story:model-result',
			'nao-story:model-error',
			'nao-story:chart-plugin-result',
			'nao-story:chart-plugin-error',
			'nao-story:chart-settings-saved',
			'nao-story:chart-settings-error',
			'nao-story:map-boundary-result',
			'nao-story:map-boundary-error',
			'nao-story:image-result',
			'nao-story:image-error',
			'nao-story:narratives-result',
			'nao-story:editing',
			'nao-story:inspector',
			'nao-story:highlight',
			'nao-story:theme',
			'nao-story:shortcuts',
			'nao-story:keydown',
		].includes(value.type)
	);
};

const isStoryMessage = (value: unknown): value is { type: string } => {
	return typeof value === 'object' && value !== null && 'type' in value && typeof value.type === 'string';
};
