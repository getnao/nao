import { INLINE_PAGE_STYLES, inlinePageHeightAt, inlinePageTheme } from '@nao/shared/inline-page';
import {
	EMPTY_STORY_STATE_SNAPSHOT,
	isFromStoryChannel,
	isStoryFrameMessage,
	isStoryLinkUrl,
	STORY_CONNECT_MESSAGE,
} from '@nao/shared/story-app';
import { storyThemeStyles } from '@nao/shared/story-document';
import { pageRender } from '@nao/shared/tools';
import { randomUUID } from '@nao/shared/utils';
import { useQueryClient } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { useCallback, useEffect, useEffectEvent, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { UIMessage } from '@nao/backend/chat';
import type { InlinePageHeights } from '@nao/shared/inline-page';
import type {
	StoryApp,
	StoryBlockMenuRequest,
	StoryFrameMessage,
	StoryHostMessage,
	StoryQueryResult,
} from '@nao/shared/story-app';
import type { StoryBlockReference } from '@nao/shared/types';
import type { InlinePageEdit } from '@/components/inline-page-edit-dialog';
import type { StoryTheme } from '@nao/shared/story-theme';
import type { RefObject } from 'react';
import { buildStoryFrameDocument, storyRuntimeLocation } from '@/components/custom-story/story-frame-document';
import { placeBlockMenu, StoryBlockMenu } from '@/components/story-block-menu';
import { Spinner } from '@/components/ui/spinner';
import { useAgentMessagesGetter, useAgentMessagesSelector, useAgentRunning } from '@/contexts/agent.provider';
import { useIsDarkMode } from '@/contexts/theme.provider';
import { useActiveStoryTheme } from '@/hooks/use-active-story-theme';
import { useDateFormat } from '@/hooks/use-date-format';
import { findLatestExecuteSqlInMessages, listLatestExecuteSqlInMessages } from '@/lib/execute-sql-messages';
import { readBlockAsk } from '@/lib/story-element-ask';
import { exportStoryTable, tableToTsv } from '@/lib/table-export';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';
import { chatPendingCitationStore } from '@/stores/chat-pending-citation';

const MAX_INLINE_HEIGHT = 1600;
/** Chrome stops rendering a zero-area cross-origin frame, so the page could never report its height. */
const MIN_INLINE_HEIGHT = 1;
/** Reserved for a page whose preview could not be measured. */
const UNMEASURED_HEIGHT = 360;
/** For a page that never reports it has drawn. Long, as a slow machine would otherwise show the page still loading. */
const DRAWN_TIMEOUT_MS = 2000;
/** Fast loads reveal directly onto the chat background without flashing a loader. */
const LOADER_DELAY_MS = 250;
/** Cap on inline query rows embedded straight into the frame's boot payload; larger ones still load via MessagePort. */
const MAX_EMBEDDED_QUERY_BYTES = 128 * 1024;
const NAVIGATED_AWAY_MESSAGE = 'The page tried to navigate away from its frame and was stopped.';
const UNSUPPORTED_MESSAGE =
	'A page shown in the chat only reads the queries the chat ran. Save it as a story for the rest.';

/** Requests of the story runtime an inline page cannot answer, with the error reply each one waits for. */
const UNSUPPORTED_REQUESTS: Partial<Record<StoryFrameMessage['type'], StoryHostMessage['type']>> = {
	'nao-story:sql': 'nao-story:query-error',
	'nao-story:models': 'nao-story:models-error',
	'nao-story:model': 'nao-story:model-error',
	'nao-story:chart-plugin': 'nao-story:chart-plugin-error',
	'nao-story:map-boundary': 'nao-story:map-boundary-error',
	'nao-story:image': 'nao-story:image-error',
};

interface InlinePageFrameProps {
	app: StoryApp;
	chatId: string;
	title: string;
	/** Measured in the preview: the frame opens at its final height, so the conversation does not move. */
	heights?: InlinePageHeights;
	/** Sizes the frame to its content, in the chat; otherwise it fills its container, as in the side panel. */
	fitContent?: boolean;
	/** Puts the edit button on the blocks of the page. */
	onEdit?: (edit: InlinePageEdit) => void;
}

/** Runs a page shown by `page_render` in the custom-story runtime, reading the rows of its chat's queries. */
export function InlinePageFrame({ app, chatId, title, heights, fitContent = false, onEdit }: InlinePageFrameProps) {
	const iframeRef = useRef<HTMLIFrameElement>(null);
	const portRef = useRef<MessagePort | null>(null);
	const loadCountRef = useRef(0);
	const [isDrawn, setIsDrawn] = useState(false);
	const [showLoader, setShowLoader] = useState(false);
	const [contentHeight, setContentHeight] = useState<number>();
	const reservedHeight = useReservedHeight(iframeRef, heights);
	const [navigatedAway, setNavigatedAway] = useState(false);
	const [menu, setMenu] = useState<StoryBlockMenuRequest | null>(null);
	const queryClient = useQueryClient();
	const getMessages = useAgentMessagesGetter();
	const bootMessages = useAgentMessagesSelector(
		(messages) => messages,
		(previous, next) => readPageQueries(app.bundle, previous) === readPageQueries(app.bundle, next),
	);
	const theme = usePageTheme();
	const [bootTheme] = useState(theme);
	const lastSentThemeRef = useRef(bootTheme);
	const { initialQueries, previewQueryIds } = useMemo(
		() => collectInlinePageQueries(app.bundle, bootMessages),
		[app.bundle, bootMessages],
	);
	const frameDocument = useMemo(
		() => buildFrameDocument(app, bootTheme, fitContent, initialQueries),
		[app, bootTheme, fitContent, initialQueries],
	);

	useEffect(() => {
		for (const queryId of previewQueryIds) {
			void queryClient.prefetchQuery(trpc.chat.getQueryData.queryOptions({ chatId, queryId }));
		}
	}, [chatId, previewQueryIds, queryClient]);

	const dateFormat = useDateFormat();
	const isEditable = onEdit !== undefined;
	const isEditableNow = useEffectEvent(() => isEditable);
	const requestEdit = useEffectEvent((edit: InlinePageEdit) => onEdit?.(edit));
	const readTheme = useEffectEvent(() => theme);
	const readDateFormat = useEffectEvent(() => dateFormat);
	const fetchChatQuery = useChatQueryData(chatId);
	const fetchQueryData = useEffectEvent(fetchChatQuery);
	const findQuerySql = (queryId: string) => findLatestExecuteSqlInMessages(getMessages(), queryId)?.input?.sql_query;
	const readQuerySql = useEffectEvent(findQuerySql);

	useEffect(() => {
		const reply = (message: StoryHostMessage) => portRef.current?.postMessage(message);

		let isReady = false;
		let pendingQueries = 0;
		let drawTimer: number | undefined;
		const showOnceDrawn = () => {
			window.clearTimeout(drawTimer);
			if (isReady && pendingQueries === 0) {
				drawTimer = window.setTimeout(() => setIsDrawn(true), DRAWN_TIMEOUT_MS);
			}
		};

		const answerQuery = async ({ requestId, queryId, fresh, inputs }: QueryRequest) => {
			pendingQueries += 1;
			showOnceDrawn();
			try {
				if (inputs) {
					throw new Error(UNSUPPORTED_MESSAGE);
				}
				reply({
					type: 'nao-story:query-result',
					requestId,
					result: await fetchQueryData(queryId, fresh === true),
				});
			} catch (error) {
				reply({ type: 'nao-story:query-error', requestId, message: describeError(error) });
			} finally {
				pendingQueries -= 1;
				showOnceDrawn();
			}
		};

		const answerQuerySql = (requestId: string, queryId: string) => {
			const sqlQuery = readQuerySql(queryId);
			reply(
				sqlQuery === undefined
					? {
							type: 'nao-story:query-sql-error',
							requestId,
							message: missingQueryMessage(queryId),
						}
					: { type: 'nao-story:query-sql-result', requestId, sqlQuery },
			);
		};

		const dispatch = (message: StoryFrameMessage) => {
			switch (message.type) {
				case 'nao-story:ready': {
					const currentTheme = readTheme();
					if (currentTheme !== lastSentThemeRef.current) {
						lastSentThemeRef.current = currentTheme;
						reply({ type: 'nao-story:theme', theme: currentTheme, css: storyThemeStyles(currentTheme) });
					}
					reply(editingMessage(isEditableNow()));
					isReady = true;
					showOnceDrawn();
					return;
				}
				case 'nao-story:drawn':
					if (pendingQueries === 0) {
						window.clearTimeout(drawTimer);
						setIsDrawn(true);
					}
					return;
				case 'nao-story:error':
					window.clearTimeout(drawTimer);
					setIsDrawn(true);
					return;
				case 'nao-story:query':
					void answerQuery(message);
					return;
				case 'nao-story:query-sql':
					answerQuerySql(message.requestId, message.queryId);
					return;
				case 'nao-story:narratives':
					reply({ type: 'nao-story:narratives-result', requestId: message.requestId, narratives: {} });
					return;
				case 'nao-story:size':
					if (Number.isFinite(message.height)) {
						setContentHeight(message.height);
					}
					return;
				case 'nao-story:open-url':
					if (isUserGesture() && isStoryLinkUrl(message.url)) {
						window.open(message.url, '_blank', 'noopener,noreferrer');
					}
					return;
				case 'nao-story:edit-block':
					requestEdit({ kind: 'chart', request: message });
					return;
				case 'nao-story:edit-table-format':
					requestEdit({ kind: 'table', request: message });
					return;
				case 'nao-story:ask-block':
					if (isEditableNow()) {
						askAboutBlock(chatId, message.block);
					}
					return;
				case 'nao-story:block-menu':
					setMenu(placeBlockMenu(message, iframeRef.current));
					return;
				case 'nao-story:copy-table':
					if (isUserGesture()) {
						void navigator.clipboard.writeText(
							tableToTsv(message.columns, message.rows, readDateFormat(), message.columnLabels),
						);
					}
					return;
				case 'nao-story:export-table':
					if (isUserGesture()) {
						exportStoryTable(message, readDateFormat());
					}
					return;
			}
			const errorType = UNSUPPORTED_REQUESTS[message.type];
			if (errorType && 'requestId' in message) {
				reply({
					type: errorType,
					requestId: message.requestId,
					message: UNSUPPORTED_MESSAGE,
				} as StoryHostMessage);
			}
		};

		/** A page's top-level `await nao.query()` asks before it is ready, and only hears replies on the port. */
		const connectPort = () => {
			const { port1, port2 } = new MessageChannel();
			port1.onmessage = (event: MessageEvent<unknown>) => {
				if (isStoryFrameMessage(event.data)) {
					dispatch(event.data);
				}
			};
			portRef.current = port1;
			iframeRef.current?.contentWindow?.postMessage({ type: STORY_CONNECT_MESSAGE }, '*', [port2]);
		};

		const handleMessage = (event: MessageEvent<unknown>) => {
			const isFromPage =
				event.source === iframeRef.current?.contentWindow &&
				loadCountRef.current <= 1 &&
				isFromStoryChannel(event.data, frameDocument.channel);
			if (!isFromPage || !isStoryFrameMessage(event.data)) {
				return;
			}
			if (!portRef.current) {
				connectPort();
			}
			dispatch(event.data);
		};

		loadCountRef.current = 0;
		lastSentThemeRef.current = bootTheme;
		window.addEventListener('message', handleMessage);
		return () => {
			window.clearTimeout(drawTimer);
			window.removeEventListener('message', handleMessage);
			portRef.current?.close();
			portRef.current = null;
		};
	}, [bootTheme, chatId, frameDocument]);

	useEffect(() => {
		if (portRef.current && theme !== lastSentThemeRef.current) {
			lastSentThemeRef.current = theme;
			portRef.current.postMessage({
				type: 'nao-story:theme',
				theme,
				css: storyThemeStyles(theme),
			} satisfies StoryHostMessage);
		}
	}, [theme]);

	useEffect(() => portRef.current?.postMessage(editingMessage(isEditable)), [isEditable]);

	useEffect(() => {
		if (isDrawn) {
			return;
		}
		setShowLoader(false);
		const timer = window.setTimeout(() => setShowLoader(true), LOADER_DELAY_MS);
		return () => window.clearTimeout(timer);
	}, [isDrawn, frameDocument]);

	const handleLoad = () => {
		loadCountRef.current += 1;
		if (loadCountRef.current > 1) {
			setNavigatedAway(true);
		}
	};

	if (navigatedAway) {
		return <div className='p-4 text-sm text-muted-foreground'>{NAVIGATED_AWAY_MESSAGE}</div>;
	}

	const height = isDrawn && contentHeight !== undefined ? contentHeight : reservedHeight;

	return (
		<div className={cn('relative', !fitContent && 'flex min-h-0 flex-1 flex-col')}>
			<div
				aria-hidden={isDrawn || !showLoader}
				className={cn(
					'pointer-events-none absolute inset-0 flex items-center justify-center transition-opacity duration-200 ease-out',
					!isDrawn && showLoader ? 'opacity-100' : 'opacity-0',
				)}
			>
				{showLoader && <Spinner className={isDrawn ? 'animate-none' : undefined} />}
			</div>
			<iframe
				ref={iframeRef}
				title={title}
				sandbox='allow-scripts'
				referrerPolicy='no-referrer'
				srcDoc={frameDocument.html}
				onLoad={handleLoad}
				style={
					fitContent
						? { height: Math.min(Math.max(height, MIN_INLINE_HEIGHT), MAX_INLINE_HEIGHT) }
						: undefined
				}
				className={cn(
					'relative block w-full border-0 bg-transparent transition-opacity duration-200 ease-out',
					!isDrawn && 'opacity-0',
					!fitContent && 'min-h-0 flex-1',
				)}
			/>
			<StoryBlockMenu
				request={menu}
				onClose={() => setMenu(null)}
				loadSql={async (queryId) => {
					const sql = findQuerySql(queryId);
					if (sql === undefined) {
						throw new Error(missingQueryMessage(queryId));
					}
					return sql;
				}}
				onEdit={onEdit && ((request, view) => onEdit({ kind: 'chart', request, view }))}
				editorShowsQuery
				onAsk={isEditable ? (block) => askAboutBlock(chatId, block) : undefined}
			/>
		</div>
	);
}

function askAboutBlock(chatId: string, block: StoryBlockReference): void {
	const ask = readBlockAsk(block);
	if (ask) {
		chatPendingCitationStore.add(chatId, { ...ask, start: 0, end: 0, intent: 'edit' });
	}
}

function missingQueryMessage(queryId: string): string {
	return `Query ${queryId} was not run in this chat.`;
}

function editingMessage(enabled: boolean): StoryHostMessage {
	return { type: 'nao-story:editing', enabled };
}

/** Read before the first paint, from the width the conversation gives the frame. */
function useReservedHeight(iframeRef: RefObject<HTMLIFrameElement | null>, heights: InlinePageHeights = []): number {
	const [width, setWidth] = useState(0);
	useLayoutEffect(() => setWidth(iframeRef.current?.clientWidth ?? 0), [iframeRef]);
	return inlinePageHeightAt(heights, width) ?? UNMEASURED_HEIGHT;
}

type QueryRequest = Extract<StoryFrameMessage, { type: 'nao-story:query' }>;

/** Reads the rows of a chat query; one of the running answer may only be found once the answer is saved. */
export function useChatQueryData(chatId: string) {
	const queryClient = useQueryClient();
	const getMessages = useAgentMessagesGetter();
	const answerEndRef = useAnswerEnd();
	return useCallback(
		async (queryId: string, fresh: boolean): Promise<StoryQueryResult> => {
			if (!fresh) {
				const local = findLatestExecuteSqlInMessages(getMessages(), queryId);
				if (local && !local.output.is_preview) {
					return {
						columns: local.output.columns,
						data: local.output.data.slice(0, pageRender.MAX_INLINE_PAGE_ROWS),
					};
				}
			}
			const options = trpc.chat.getQueryData.queryOptions({ chatId, queryId });
			const answerEnd = answerEndRef.current;
			try {
				return await queryClient.fetchQuery(fresh ? { ...options, staleTime: 0 } : options);
			} catch (error) {
				if (!answerEnd || !isNotFound(error)) {
					throw error;
				}
				await answerEnd;
				return queryClient.fetchQuery({ ...options, staleTime: 0 });
			}
		},
		[chatId, queryClient, getMessages, answerEndRef],
	);
}

/**
 * Settles when the chat's running answer ends, once its queries are saved.
 * Another backend instance only finds a running answer's queries then.
 */
function useAnswerEnd() {
	const isRunning = useAgentRunning();
	const answerEndRef = useRef<Promise<void> | null>(null);
	useEffect(() => {
		if (!isRunning) {
			return;
		}
		let settle = () => {};
		answerEndRef.current = new Promise((resolve) => {
			settle = resolve;
		});
		return () => {
			answerEndRef.current = null;
			settle();
		};
	}, [isRunning]);
	return answerEndRef;
}

/** The chat's own look, in its light or dark mode, with the accent and chart colours of the project's stories. */
function usePageTheme(): StoryTheme {
	const projectTheme = useActiveStoryTheme();
	const isDarkMode = useIsDarkMode();
	return useMemo(() => inlinePageTheme(projectTheme, isDarkMode ? 'dark' : 'light'), [projectTheme, isDarkMode]);
}

function buildFrameDocument(
	app: StoryApp,
	theme: StoryTheme,
	fitsContent: boolean,
	initialQueries: Record<string, StoryQueryResult>,
): { html: string; channel: string } {
	const channel = randomUUID();
	const html = buildStoryFrameDocument({
		app,
		styles: [INLINE_PAGE_STYLES],
		theme,
		state: EMPTY_STORY_STATE_SNAPSHOT,
		runtime: storyRuntimeLocation(),
		channel,
		fitsContent,
		initialQueries,
	});
	return { html, channel };
}

/**
 * Splits referenced chat queries into full results already in memory (embedded at boot for zero-RTT first paint)
 * and truncated previews (prefetched immediately in parallel while the iframe boots).
 */
function collectInlinePageQueries(
	bundle: string,
	messages: UIMessage[],
): { initialQueries: Record<string, StoryQueryResult>; previewQueryIds: string[] } {
	const initialQueries: Record<string, StoryQueryResult> = {};
	const previewQueryIds: string[] = [];
	let embeddedBytes = 0;

	for (const [queryId, source] of listLatestExecuteSqlInMessages(messages)) {
		if (!bundle.includes(queryId)) {
			continue;
		}
		if (source.output.is_preview) {
			previewQueryIds.push(queryId);
			continue;
		}
		const result: StoryQueryResult = {
			columns: source.output.columns,
			data: source.output.data.slice(0, pageRender.MAX_INLINE_PAGE_ROWS),
		};
		const estimatedBytes = JSON.stringify(result).length;
		if (embeddedBytes + estimatedBytes <= MAX_EMBEDDED_QUERY_BYTES) {
			initialQueries[queryId] = result;
			embeddedBytes += estimatedBytes;
		}
	}
	return { initialQueries, previewQueryIds };
}

/** Changes when a query the page reads is edited or run again, so the page starts again with the new rows. */
function readPageQueries(bundle: string, messages: UIMessage[]): string {
	return JSON.stringify(
		[...listLatestExecuteSqlInMessages(messages)]
			.filter(([queryId]) => bundle.includes(queryId))
			.map(([queryId, source]) => [queryId, source.input?.sql_query, source.output.revision]),
	);
}

function isNotFound(error: unknown): boolean {
	return error instanceof TRPCClientError && error.data?.code === 'NOT_FOUND';
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : 'The query could not be loaded.';
}

function isUserGesture(): boolean {
	return navigator.userActivation?.isActive ?? false;
}
