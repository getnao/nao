import { matchesShortcut, replayKeydown, snapshotKeydown } from '@nao/shared/keyboard-shortcut';
import {
	isStoryConnectMessage,
	isStoryHostMessage,
	STORY_HTML_API_GLOBAL,
	STORY_PENDING_CHARTS_ATTRIBUTE,
	STORY_PRINT_FLAG,
	STORY_THEME_STYLE_ID,
} from '@nao/shared/story-app';
import { hasStoryQueryInputs, storySqlRequestKey } from '@nao/shared/story-query-inputs';
import { isInlineStoryImage } from '@nao/shared/story-image';
import { randomUUID } from '@nao/shared/utils';
import { Component, createElement } from 'react';
import { createRoot } from 'react-dom/client';

import { resolveBlockColors } from './story-colors';
import { readExportedQueryData, readExportedRequest } from './story-export-query';
import { routeLinkClicks } from './story-links';
import { initStoryState, readStoryState, writeStoryState } from './story-state';
import type { StoryModel, StoryModelRequest, StoryModelResult } from '@nao/shared/story-models';
import type { StoryQueryInputs } from '@nao/shared/story-query-inputs';
import type { ErrorInfo, ReactNode } from 'react';
import type { Shortcut } from '@nao/shared/keyboard-shortcut';
import type { StoryTheme } from '@nao/shared/story-theme';
import type { StoryBlockReference } from '@nao/shared/types';
import type {
	StoryAppKind,
	StoryBlockEditPayload,
	StoryBlockEditRequest,
	StoryBlockMenuRequest,
	StoryChartSettingsSave,
	StoryElementAsk,
	StoryTableFormatEditRequest,
	StoryExportData,
	StoryFrameMessage,
	StoryHostMessage,
	StoryHtmlApi,
	StoryHtmlStateApi,
	StoryMapBoundary,
	StoryNarratives,
	StoryQueryRequestOptions,
	StoryQueryResult,
	StorySqlRequestOptions,
	StoryStateSnapshot,
	StoryTableExportFormat,
} from '@nao/shared/story-app';

interface BootOptions {
	kind?: StoryAppKind;
	source: string;
	theme: StoryTheme;
	exportData?: StoryExportData;
	/** Query rows already present in the chat when the frame boots, so the first render needs no round-trip. */
	initialQueries?: Record<string, StoryQueryResult>;
	state?: StoryStateSnapshot;
	channel?: string;
	/** The host sizes the frame to the page, so the page reports its height from the start, crash included. */
	fitsContent?: boolean;
}

interface PendingRequest<T> {
	resolve: (result: T) => void;
	reject: (error: Error) => void;
}

const HOST_REPLY_TIMEOUT_MS = 120_000;
const OFFLINE_MODEL_MESSAGE = 'This copy of the story cannot call models: open it in nao to ask them.';
const pendingQueries = new Map<string, PendingRequest<StoryQueryResult>>();
const pendingQuerySql = new Map<string, PendingRequest<string>>();
const pendingChartPlugins = new Map<string, PendingRequest<string>>();
const pendingChartSettingsSaves = new Map<string, PendingRequest<void>>();
const pendingMapBoundaries = new Map<string, PendingRequest<StoryMapBoundary>>();
const pendingModels = new Map<string, PendingRequest<StoryModel[]>>();
const pendingModelCalls = new Map<string, PendingRequest<StoryModelResult>>();
const pendingImages = new Map<string, PendingRequest<string>>();
const pendingNarratives = new Map<string, PendingRequest<StoryNarratives>>();
const editingListeners = new Set<() => void>();
const themeListeners = new Set<() => void>();
let activeTheme: StoryTheme | null = null;
let editingEnabled = false;
let exportData: StoryExportData | null = null;
let initialQueries: Record<string, StoryQueryResult> | null = null;
let frameChannel: string | undefined;
let hostPort: MessagePort | null = null;
let hostShortcuts: Shortcut[] = [];
let stopPendingHighlight: () => void = () => {};
let inspectorSequence = 0;
let highlightSequence = 0;
let fitsContentMode = false;
let hasMounted = false;
let hasSentDrawn = false;
let drawFrame = 0;
let skeletonObserver: MutationObserver | null = null;
let drawingCharts = 0;

export async function bootStory({
	kind = 'react',
	source,
	theme,
	exportData: embeddedData,
	initialQueries: preloadedQueries,
	state,
	channel,
	fitsContent = false,
}: BootOptions): Promise<void> {
	activeTheme = theme;
	frameChannel = channel;
	exportData = embeddedData ?? null;
	initialQueries = preloadedQueries ?? null;
	fitsContentMode = fitsContent;
	hasMounted = false;
	hasSentDrawn = false;
	activateAsyncFonts();
	bootStoryState(state);
	installGlobalErrorReporting();
	if (!exportData) {
		routeLinkClicks((url) => send({ type: 'nao-story:open-url', url }));
	}
	if (fitsContent) {
		reportContentHeight();
	}

	try {
		if (kind === 'html') {
			await runHtmlStory(source);
		} else {
			await mountReactStory(source);
		}
		hasMounted = true;
		send({ type: 'nao-story:ready' });
		document.documentElement.dataset.naoStoryReady = 'true';
		scheduleDrawnCheck();
	} catch (error) {
		reportError(error);
		showCrash(error);
	}
}

/** Flips non-blocking font stylesheets to active media as soon as they finish downloading. */
function activateAsyncFonts(): void {
	for (const link of document.head.querySelectorAll<HTMLLinkElement>('link[data-nao-font]')) {
		const activate = () => {
			link.media = 'all';
		};
		if (link.sheet) {
			activate();
		} else {
			link.addEventListener('load', activate, { once: true });
		}
	}
}

/** Lets a host that sizes the frame to its content, like an inline page in the chat, follow it as it changes. */
function reportContentHeight(): void {
	const root = document.documentElement;
	new ResizeObserver(() => {
		sendCurrentHeight();
	}).observe(root);
}

function sendCurrentHeight(): void {
	send({ type: 'nao-story:size', height: Math.ceil(document.documentElement.getBoundingClientRect().height) });
}

/** Tells an inline host the chart has painted its real content at its measured height, instead of waiting on a fixed timer. */
function scheduleDrawnCheck(): void {
	if (!fitsContentMode || hasSentDrawn || !hasMounted || pendingQueries.size > 0) {
		return;
	}
	cancelAnimationFrame(drawFrame);
	drawFrame = requestAnimationFrame(() => {
		drawFrame = requestAnimationFrame(() => {
			if (hasSentDrawn || pendingQueries.size > 0) {
				return;
			}
			if (document.querySelector('.nao-skeleton')) {
				watchForSkeletonRemoval();
				return;
			}
			skeletonObserver?.disconnect();
			skeletonObserver = null;
			hasSentDrawn = true;
			sendCurrentHeight();
			send({ type: 'nao-story:drawn' });
		});
	});
}

function watchForSkeletonRemoval(): void {
	if (skeletonObserver) {
		return;
	}
	const root = document.getElementById('root') ?? document.body;
	skeletonObserver = new MutationObserver(() => {
		if (!document.querySelector('.nao-skeleton')) {
			skeletonObserver?.disconnect();
			skeletonObserver = null;
			scheduleDrawnCheck();
		}
	});
	skeletonObserver.observe(root, { childList: true, subtree: true });
}

async function mountReactStory(source: string): Promise<void> {
	const container = document.getElementById('root');
	if (!container) {
		throw new Error('Story frame is missing its #root element.');
	}
	const App = await loadStoryComponent(source);
	createRoot(container).render(createElement(StoryErrorBoundary, null, createElement(App)));
}

/** An HTML story's scripts were bundled into `source` at build time; they reach the host through the `nao` global. */
async function runHtmlStory(source: string): Promise<void> {
	exposeHtmlApi();
	if (source.trim() !== '') {
		await importStoryModule(source);
	}
}

function exposeHtmlApi(): void {
	const api: StoryHtmlApi = {
		query: requestQueryData,
		sql: requestSql,
		models: requestModels,
		model: requestModel,
		querySql: requestQuerySql,
		narratives: requestNarratives,
		mapBoundary: requestMapBoundary,
		image: requestImage,
		theme: getStoryTheme,
		onTheme: (listener) =>
			subscribeToTheme(() => {
				if (activeTheme) {
					listener(activeTheme);
				}
			}),
		isExport: isStoryExport,
		isPrint: isPrintMode,
		state: htmlStateApi(false),
		sharedState: htmlStateApi(true),
	};
	Object.defineProperty(globalThis, STORY_HTML_API_GLOBAL, { value: Object.freeze(api), enumerable: true });
}

/** Synchronous lookup for query rows already embedded at boot, so hooks render data on frame 1. */
export function readInitialQueryData(queryId: string, inputs?: StoryQueryInputs): StoryQueryResult | null {
	if (hasStoryQueryInputs(inputs)) {
		return null;
	}
	if (initialQueries && Object.hasOwn(initialQueries, queryId)) {
		return initialQueries[queryId];
	}
	return null;
}

export function requestQueryData(
	queryId: string,
	{ fresh = false, filters, params }: StoryQueryRequestOptions = {},
): Promise<StoryQueryResult> {
	const inputs = { filters, params };
	if (exportData) {
		return readExportedQueryData(exportData, queryId, inputs);
	}
	if (!fresh) {
		const preloaded = readInitialQueryData(queryId, inputs);
		if (preloaded) {
			return Promise.resolve(preloaded);
		}
	}
	return awaitReply(pendingQueries, (requestId) => ({
		type: 'nao-story:query',
		requestId,
		queryId,
		fresh,
		...(hasStoryQueryInputs(inputs) && { inputs }),
	}));
}

/** SQL the story writes itself runs as its viewer, with what nao lets that viewer read. */
export function requestSql(
	sql: string,
	{ databaseId, filters, fresh = false }: StorySqlRequestOptions = {},
): Promise<StoryQueryResult> {
	if (exportData) {
		return readExportedRequest(exportData, storySqlRequestKey({ sql, databaseId, filters }));
	}
	return awaitReply(pendingQueries, (requestId) => ({
		type: 'nao-story:sql',
		requestId,
		sql,
		databaseId,
		filters,
		fresh,
	}));
}

/** A downloaded story lists no model: it has nobody to call one as. */
export function requestModels(): Promise<StoryModel[]> {
	if (exportData) {
		return Promise.resolve([]);
	}
	return awaitReply(pendingModels, (requestId) => ({ type: 'nao-story:models', requestId }));
}

export function requestModel(
	request: StoryModelRequest,
	{ fresh = false }: { fresh?: boolean } = {},
): Promise<StoryModelResult> {
	if (exportData) {
		return Promise.reject(new Error(OFFLINE_MODEL_MESSAGE));
	}
	return awaitReply(pendingModelCalls, (requestId) => ({ type: 'nao-story:model', requestId, request, fresh }));
}

export function requestNarratives(): Promise<StoryNarratives> {
	if (exportData) {
		return Promise.resolve(exportData.narratives);
	}
	return awaitReply(pendingNarratives, (requestId) => ({ type: 'nao-story:narratives', requestId })).catch(
		(): StoryNarratives => ({}),
	);
}

export function isStoryExport(): boolean {
	return exportData !== null;
}

export function isPrintMode(): boolean {
	return (globalThis as { [STORY_PRINT_FLAG]?: unknown })[STORY_PRINT_FLAG] === true;
}

export function getStoryTheme(): StoryTheme | null {
	return activeTheme;
}

export function subscribeToTheme(listener: () => void): () => void {
	themeListeners.add(listener);
	return () => {
		themeListeners.delete(listener);
	};
}

export function copyTable(
	columns: string[],
	rows: Record<string, unknown>[],
	columnLabels?: Record<string, string>,
): void {
	send({ type: 'nao-story:copy-table', columns, columnLabels, rows });
}

export function exportTable(
	format: StoryTableExportFormat,
	filename: string,
	columns: string[],
	rows: Record<string, unknown>[],
	columnLabels?: Record<string, string>,
): void {
	send({ type: 'nao-story:export-table', format, filename, columns, columnLabels, rows });
}

export function isEditingEnabled(): boolean {
	return editingEnabled;
}

export function subscribeToEditing(listener: () => void): () => void {
	editingListeners.add(listener);
	return () => {
		editingListeners.delete(listener);
	};
}

export function requestBlockEdit(request: StoryBlockEditRequest): void {
	send({ type: 'nao-story:edit-block', ...toEditPayload(request) });
}

export function requestBlockMenu({
	edit,
	rows,
	...menu
}: Omit<StoryBlockMenuRequest, 'edit'> & { edit?: StoryBlockEditRequest }): void {
	send({
		type: 'nao-story:block-menu',
		...menu,
		rows: toJsonSafe(rows),
		edit: edit && toEditPayload(edit),
	});
}

function toEditPayload({ block, config, columns, rows }: StoryBlockEditRequest): StoryBlockEditPayload {
	return {
		block: { component: block.component, props: toJsonSafe(block.props) },
		config,
		columns,
		rows: toJsonSafe(rows),
		colors: resolveBlockColors(config),
	};
}

export function requestTableFormatEdit({ block, formats, columns, rows }: StoryTableFormatEditRequest): void {
	send({
		type: 'nao-story:edit-table-format',
		block: { component: block.component, props: toJsonSafe(block.props) },
		formats: toJsonSafe(formats),
		columns,
		rows: toJsonSafe(rows),
	});
}

export function requestBlockAsk(block: StoryBlockReference): void {
	send({ type: 'nao-story:ask-block', block });
}

function requestElementAsk({ block, text }: StoryElementAsk): void {
	send({ type: 'nao-story:ask', block: toJsonSafe(block), text });
}

export function requestQuerySql(queryId: string): Promise<string> {
	return awaitReply(pendingQuerySql, (requestId) => ({ type: 'nao-story:query-sql', requestId, queryId }));
}

/** The module source of a project chart plugin (`agent/charts/<type>.js`). */
export function requestChartPlugin(chartType: string): Promise<string> {
	if (exportData) {
		return readExportedChartPlugin(exportData, chartType);
	}
	return awaitReply(pendingChartPlugins, (requestId) => ({ type: 'nao-story:chart-plugin', requestId, chartType }));
}

export async function requestChartSettingsSave({ block, settings }: StoryChartSettingsSave): Promise<void> {
	return awaitReply(pendingChartSettingsSaves, (requestId) => ({
		type: 'nao-story:save-chart-settings',
		requestId,
		block: toJsonSafe(block),
		settings: toJsonSafe(settings ?? null),
	}));
}

/** Counts a chart plugin as drawing until the returned function is called, so the PDF waits for it. */
export function beginChartDrawing(): () => void {
	let finished = false;
	updateDrawingCharts(1);
	return () => {
		if (!finished) {
			finished = true;
			updateDrawingCharts(-1);
		}
	};
}

export function requestMapBoundary(key: string): Promise<StoryMapBoundary> {
	if (exportData) {
		return readExportedMapBoundary(exportData, key);
	}
	return awaitReply(pendingMapBoundaries, (requestId) => ({ type: 'nao-story:map-boundary', requestId, key }));
}

/** The frame cannot reach any image host, so the host reads the image and answers with a `data:` URL. */
export function requestImage(src: string): Promise<string> {
	if (isInlineStoryImage(src)) {
		return Promise.resolve(src);
	}
	if (exportData) {
		return readExportedImage(exportData, src);
	}
	return awaitReply(pendingImages, (requestId) => ({ type: 'nao-story:image', requestId, src }));
}

window.addEventListener('message', (event: MessageEvent<unknown>) => {
	const isConnect =
		event.source === window.parent &&
		hostPort === null &&
		event.ports.length === 1 &&
		isStoryConnectMessage(event.data);
	if (!isConnect) {
		return;
	}
	hostPort = event.ports[0];
	hostPort.onmessage = (portEvent: MessageEvent<unknown>) => handleHostMessage(portEvent.data);
});

document.addEventListener('keydown', (event: KeyboardEvent) => {
	if (!event.isTrusted || !hostShortcuts.some((shortcut) => matchesShortcut(event, shortcut))) {
		return;
	}
	event.preventDefault();
	send({ type: 'nao-story:keydown', ...snapshotKeydown(event) });
});

function handleHostMessage(message: unknown): void {
	if (!isStoryHostMessage(message)) {
		return;
	}
	if (message.type === 'nao-story:editing') {
		editingEnabled = message.enabled;
		editingListeners.forEach((listener) => listener());
		return;
	}
	if (message.type === 'nao-story:inspector') {
		const sequence = ++inspectorSequence;
		if (!message.enabled && sequence === 1) {
			return;
		}
		void import('./story-inspector').then(({ configureStoryInspector }) => {
			if (sequence === inspectorSequence) {
				configureStoryInspector({
					onAsk: message.enabled ? requestElementAsk : null,
					selectsElements: message.selectsElements,
				});
			}
		});
		return;
	}
	if (message.type === 'nao-story:highlight') {
		const sequence = ++highlightSequence;
		stopPendingHighlight();
		void import('./story-highlight').then(({ highlightStoryElement }) => {
			if (sequence === highlightSequence) {
				stopPendingHighlight = highlightStoryElement({ block: message.block, text: message.text });
			}
		});
		return;
	}
	if (message.type === 'nao-story:theme') {
		applyTheme(message.theme, message.css);
		return;
	}
	if (message.type === 'nao-story:shortcuts') {
		hostShortcuts = message.shortcuts;
		return;
	}
	if (message.type === 'nao-story:keydown') {
		replayKeydown(window, message);
		return;
	}
	if (message.type === 'nao-story:narratives-result') {
		pendingNarratives.get(message.requestId)?.resolve(message.narratives);
		pendingNarratives.delete(message.requestId);
		return;
	}
	if (message.type === 'nao-story:query-sql-result' || message.type === 'nao-story:query-sql-error') {
		settleQuerySql(message);
		return;
	}
	if (message.type === 'nao-story:models-result') {
		resolvePending(pendingModels, message.requestId, message.models);
		return;
	}
	if (message.type === 'nao-story:model-result') {
		resolvePending(pendingModelCalls, message.requestId, message.result);
		return;
	}
	if (message.type === 'nao-story:models-error') {
		rejectPending(pendingModels, message.requestId, message.message);
		return;
	}
	if (message.type === 'nao-story:model-error') {
		rejectPending(pendingModelCalls, message.requestId, message.message);
		return;
	}
	if (message.type === 'nao-story:chart-plugin-result' || message.type === 'nao-story:chart-plugin-error') {
		settleChartPlugin(message);
		return;
	}
	if (message.type === 'nao-story:map-boundary-result' || message.type === 'nao-story:map-boundary-error') {
		settleMapBoundary(message);
		return;
	}
	if (message.type === 'nao-story:image-result') {
		resolvePending(pendingImages, message.requestId, message.dataUri);
		return;
	}
	if (message.type === 'nao-story:image-error') {
		rejectPending(pendingImages, message.requestId, message.message);
		return;
	}
	if (message.type === 'nao-story:chart-settings-saved') {
		resolvePending(pendingChartSettingsSaves, message.requestId, undefined);
		return;
	}
	if (message.type === 'nao-story:chart-settings-error') {
		rejectPending(pendingChartSettingsSaves, message.requestId, message.message);
		return;
	}
	const pending = pendingQueries.get(message.requestId);
	if (!pending) {
		return;
	}
	pendingQueries.delete(message.requestId);
	if (message.type === 'nao-story:query-result') {
		pending.resolve(message.result);
	} else {
		pending.reject(new Error(message.message));
	}
	scheduleDrawnCheck();
}

function applyTheme(theme: StoryTheme, css?: string): void {
	activeTheme = theme;
	const themeStyle = document.getElementById(STORY_THEME_STYLE_ID);
	if (themeStyle) {
		if (css !== undefined) {
			themeStyle.textContent = css;
		} else {
			void import('@nao/shared/story-document').then(({ storyThemeStyles }) => {
				if (activeTheme === theme) {
					themeStyle.textContent = storyThemeStyles(theme);
				}
			});
		}
	}
	for (const href of theme.text.fontStylesheets) {
		ensureFontStylesheet(href);
	}
	themeListeners.forEach((listener) => listener());
}

function ensureFontStylesheet(href: string): void {
	const loaded = Array.from(document.head.querySelectorAll<HTMLLinkElement>('link[rel="stylesheet"]'));
	if (loaded.some((link) => link.href === href)) {
		return;
	}
	const link = document.createElement('link');
	link.rel = 'stylesheet';
	link.href = href;
	document.head.appendChild(link);
}

function settleQuerySql(
	message: Extract<StoryHostMessage, { type: 'nao-story:query-sql-result' | 'nao-story:query-sql-error' }>,
): void {
	const pending = pendingQuerySql.get(message.requestId);
	pendingQuerySql.delete(message.requestId);
	if (message.type === 'nao-story:query-sql-result') {
		pending?.resolve(message.sqlQuery);
	} else {
		pending?.reject(new Error(message.message));
	}
}

function settleChartPlugin(
	message: Extract<StoryHostMessage, { type: 'nao-story:chart-plugin-result' | 'nao-story:chart-plugin-error' }>,
): void {
	const pending = pendingChartPlugins.get(message.requestId);
	pendingChartPlugins.delete(message.requestId);
	if (message.type === 'nao-story:chart-plugin-result') {
		pending?.resolve(message.source);
	} else {
		pending?.reject(new Error(message.message));
	}
}

function settleMapBoundary(
	message: Extract<StoryHostMessage, { type: 'nao-story:map-boundary-result' | 'nao-story:map-boundary-error' }>,
): void {
	const pending = pendingMapBoundaries.get(message.requestId);
	pendingMapBoundaries.delete(message.requestId);
	if (message.type === 'nao-story:map-boundary-result') {
		pending?.resolve(message.boundary);
	} else {
		pending?.reject(new Error(message.message));
	}
}

function updateDrawingCharts(change: number): void {
	drawingCharts += change;
	if (drawingCharts > 0) {
		document.documentElement.setAttribute(STORY_PENDING_CHARTS_ATTRIBUTE, String(drawingCharts));
	} else {
		document.documentElement.removeAttribute(STORY_PENDING_CHARTS_ATTRIBUTE);
	}
}

function resolvePending<T>(pending: Map<string, PendingRequest<T>>, requestId: string, answer: T): void {
	pending.get(requestId)?.resolve(answer);
	pending.delete(requestId);
}

function rejectPending<T>(pending: Map<string, PendingRequest<T>>, requestId: string, message: string): void {
	pending.get(requestId)?.reject(new Error(message));
	pending.delete(requestId);
}

/** A reply that never comes (host navigated away, message dropped) fails the request instead of loading forever. */
function awaitReply<T>(
	pending: Map<string, PendingRequest<T>>,
	buildMessage: (requestId: string) => StoryFrameMessage,
): Promise<T> {
	const requestId = randomUUID();
	return new Promise<T>((resolve, reject) => {
		const timeout = window.setTimeout(() => {
			pending.delete(requestId);
			reject(new Error('The story did not get an answer in time. Retry to load it again.'));
			scheduleDrawnCheck();
		}, HOST_REPLY_TIMEOUT_MS);
		pending.set(requestId, {
			resolve: (result) => {
				window.clearTimeout(timeout);
				resolve(result);
			},
			reject: (error) => {
				window.clearTimeout(timeout);
				reject(error);
			},
		});
		send(buildMessage(requestId));
	});
}

function htmlStateApi(shared: boolean): StoryHtmlStateApi {
	return {
		get: (key) => readStoryState(key, shared),
		set: (key, value) => writeStoryState(key, value, shared),
	};
}

function bootStoryState(state: StoryStateSnapshot | undefined): void {
	if (exportData) {
		initStoryState(exportData.state, null);
		return;
	}
	initStoryState(state, ({ key, value, shared }) =>
		send({ type: 'nao-story:set-state', key, value: toJsonSafe(value), shared }),
	);
}

function send(message: StoryFrameMessage): void {
	if (hostPort) {
		hostPort.postMessage(message);
	} else {
		window.parent.postMessage({ ...message, channel: frameChannel }, '*');
	}
}

function readExportedChartPlugin(data: StoryExportData, chartType: string): Promise<string> {
	const source = data.chartPlugins?.[chartType];
	return source !== undefined
		? Promise.resolve(source)
		: Promise.reject(new Error(`Custom chart "${chartType}" is not available.`));
}

function readExportedMapBoundary(data: StoryExportData, key: string): Promise<StoryMapBoundary> {
	const boundary = data.mapBoundaries?.[key];
	return boundary
		? Promise.resolve(boundary)
		: Promise.reject(
				new Error(`Map boundary "${key}" is not part of this download. It may be too large to include.`),
			);
}

function readExportedImage(data: StoryExportData, src: string): Promise<string> {
	const dataUri = data.images?.[src];
	return dataUri !== undefined
		? Promise.resolve(dataUri)
		: Promise.reject(new Error('This image is not part of this export.'));
}

function toJsonSafe<T>(value: T): T {
	return JSON.parse(JSON.stringify(value)) as T;
}

async function loadStoryComponent(source: string): Promise<() => ReactNode> {
	const module = await importStoryModule(source);
	if (typeof module.default !== 'function') {
		throw new Error('The entry file must default-export a React component.');
	}
	return module.default as () => ReactNode;
}

/** The bundle arrives as text; a same-frame blob URL turns it into an importable module without any network hop. */
async function importStoryModule(source: string): Promise<{ default?: unknown }> {
	const url = URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	try {
		return (await import(/* @vite-ignore */ url)) as { default?: unknown };
	} finally {
		URL.revokeObjectURL(url);
	}
}

/**
 * React hands event-handler errors to `window.reportError`; the sandboxed frame's opaque origin would mute them
 * to "Script error." on the way to the `error` event, so they are reported before that happens.
 */
export function installGlobalErrorReporting(): () => void {
	const originalConsoleError = console.error;
	const originalReportError = window.reportError;
	const handleError = (event: ErrorEvent) => reportError(event.error ?? event.message);
	const handleUnhandledRejection = (event: PromiseRejectionEvent) => reportError(event.reason);
	console.error = (...values: unknown[]) => {
		originalConsoleError.call(console, ...values);
		if (!isReactCaughtError(values)) {
			reportError(formatConsoleError(values), 'console');
		}
	};
	window.reportError = (error: unknown) => {
		originalConsoleError.call(console, error);
		reportError(error);
	};
	window.addEventListener('error', handleError);
	window.addEventListener('unhandledrejection', handleUnhandledRejection);
	return () => {
		console.error = originalConsoleError;
		window.reportError = originalReportError;
		window.removeEventListener('error', handleError);
		window.removeEventListener('unhandledrejection', handleUnhandledRejection);
	};
}

function isReactCaughtError(values: unknown[]): boolean {
	return (
		typeof values[0] === 'string' &&
		values[0].includes('%o') &&
		values.some((value) => typeof value === 'string' && value.includes('The above error occurred in the <'))
	);
}

function formatConsoleError(values: unknown[]): Error {
	if (values.length === 1 && values[0] instanceof Error) {
		return values[0];
	}
	return new Error(values.map(formatConsoleValue).join(' '));
}

function formatConsoleValue(value: unknown): string {
	if (typeof value === 'string' || value instanceof Error) {
		return String(value);
	}
	try {
		return JSON.stringify(value, (_key, nested: unknown) => (nested instanceof Error ? String(nested) : nested));
	} catch {
		return String(value);
	}
}

function reportError(error: unknown, source: 'runtime' | 'console' = 'runtime'): void {
	const normalized = error instanceof Error ? error : new Error(String(error));
	send({ type: 'nao-story:error', message: normalized.message, stack: normalized.stack, source });
}

function showCrash(error: unknown): void {
	const box = document.createElement('pre');
	box.className = 'nao-story-crash';
	box.textContent = error instanceof Error ? error.message : String(error);
	const container = document.getElementById('root');
	if (container) {
		container.replaceChildren(box);
	} else {
		document.body.prepend(box);
	}
}

class StoryErrorBoundary extends Component<{ children: ReactNode }, { error: Error | null }> {
	state = { error: null as Error | null };

	static getDerivedStateFromError(error: Error) {
		return { error };
	}

	componentDidCatch(error: Error, info: ErrorInfo) {
		reportError(new Error(`${error.message}${info.componentStack ?? ''}`));
	}

	render() {
		if (this.state.error) {
			return createElement('pre', { className: 'nao-story-crash' }, this.state.error.message);
		}
		return this.props.children;
	}
}
