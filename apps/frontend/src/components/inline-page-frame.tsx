import {
	EMPTY_STORY_STATE_SNAPSHOT,
	isFromStoryChannel,
	isStoryFrameMessage,
	isStoryLinkUrl,
	STORY_CONNECT_MESSAGE,
} from '@nao/shared/story-app';
import { INLINE_PAGE_STYLES } from '@nao/shared/story-document';
import { DEFAULT_STORY_THEME_PAIR } from '@nao/shared/story-theme';
import { randomUUID } from '@nao/shared/utils';
import { useQueryClient } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { useCallback, useEffect, useEffectEvent, useMemo, useRef, useState } from 'react';
import type { StoryApp, StoryFrameMessage, StoryHostMessage, StoryQueryResult } from '@nao/shared/story-app';
import type { StoryTheme } from '@nao/shared/story-theme';
import { buildStoryFrameDocument, storyRuntimeLocation } from '@/components/custom-story/story-frame-document';
import { useStoryThemeForCurrentMode } from '@/components/story-theme-provider';
import { useAgentMessagesGetter, useAgentRunning } from '@/contexts/agent.provider';
import { useActiveStoryTheme } from '@/hooks/use-active-story-theme';
import { useDateFormat } from '@/hooks/use-date-format';
import { findLatestExecuteSqlInMessages } from '@/lib/execute-sql-messages';
import { exportStoryTable, tableToTsv } from '@/lib/table-export';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

const MAX_INLINE_HEIGHT = 1600;
/** Chrome stops rendering a zero-area cross-origin frame, so the page could never report its height. */
const MIN_INLINE_HEIGHT = 1;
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
	/** Sizes the frame to its content, in the chat; otherwise it fills its container, as in the side panel. */
	fitContent?: boolean;
}

/** Runs a page shown by `page_render` in the custom-story runtime, reading the rows of its chat's queries. */
export function InlinePageFrame({ app, chatId, title, fitContent = false }: InlinePageFrameProps) {
	const iframeRef = useRef<HTMLIFrameElement>(null);
	const portRef = useRef<MessagePort | null>(null);
	const loadCountRef = useRef(0);
	const [contentHeight, setContentHeight] = useState(MIN_INLINE_HEIGHT);
	const [navigatedAway, setNavigatedAway] = useState(false);
	const theme = usePageTheme();
	const [bootTheme] = useState(theme);
	const frameDocument = useMemo(() => buildFrameDocument(app, bootTheme, fitContent), [app, bootTheme, fitContent]);

	const dateFormat = useDateFormat();
	const readTheme = useEffectEvent(() => theme);
	const readDateFormat = useEffectEvent(() => dateFormat);
	const fetchChatQuery = useChatQueryData(chatId);
	const fetchQueryData = useEffectEvent(fetchChatQuery);
	const getMessages = useAgentMessagesGetter();
	const readQuerySql = useEffectEvent(
		(queryId: string) => findLatestExecuteSqlInMessages(getMessages(), queryId)?.input?.sql_query,
	);

	useEffect(() => {
		const reply = (message: StoryHostMessage) => portRef.current?.postMessage(message);

		const answerQuery = async ({ requestId, queryId, fresh, inputs }: QueryRequest) => {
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
			}
		};

		const answerQuerySql = (requestId: string, queryId: string) => {
			const sqlQuery = readQuerySql(queryId);
			reply(
				sqlQuery === undefined
					? {
							type: 'nao-story:query-sql-error',
							requestId,
							message: `Query ${queryId} was not run in this chat.`,
						}
					: { type: 'nao-story:query-sql-result', requestId, sqlQuery },
			);
		};

		const dispatch = (message: StoryFrameMessage) => {
			switch (message.type) {
				case 'nao-story:ready':
					reply({ type: 'nao-story:theme', theme: readTheme() });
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
				case 'nao-story:copy-table':
					if (isUserGesture()) {
						void navigator.clipboard.writeText(tableToTsv(message.columns, message.rows, readDateFormat()));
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
		window.addEventListener('message', handleMessage);
		return () => {
			window.removeEventListener('message', handleMessage);
			portRef.current?.close();
			portRef.current = null;
		};
	}, [frameDocument]);

	useEffect(() => {
		portRef.current?.postMessage({ type: 'nao-story:theme', theme } satisfies StoryHostMessage);
	}, [theme]);

	const handleLoad = () => {
		loadCountRef.current += 1;
		if (loadCountRef.current > 1) {
			setNavigatedAway(true);
		}
	};

	if (navigatedAway) {
		return <div className='p-4 text-sm text-muted-foreground'>{NAVIGATED_AWAY_MESSAGE}</div>;
	}

	return (
		<iframe
			ref={iframeRef}
			title={title}
			sandbox='allow-scripts'
			referrerPolicy='no-referrer'
			srcDoc={frameDocument.html}
			onLoad={handleLoad}
			style={
				fitContent
					? { height: Math.min(Math.max(contentHeight, MIN_INLINE_HEIGHT), MAX_INLINE_HEIGHT) }
					: undefined
			}
			className={cn('block w-full border-0 bg-transparent', !fitContent && 'min-h-0 flex-1')}
		/>
	);
}

type QueryRequest = Extract<StoryFrameMessage, { type: 'nao-story:query' }>;

/** Reads the rows of a chat query; one of the running answer may only be found once the answer is saved. */
export function useChatQueryData(chatId: string) {
	const queryClient = useQueryClient();
	const answerEndRef = useAnswerEnd();
	return useCallback(
		async (queryId: string, fresh: boolean): Promise<StoryQueryResult> => {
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
		[chatId, queryClient, answerEndRef],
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

/** The project's story theme, so an inline page looks like the stories, in the chat's light or dark mode. */
function usePageTheme(): StoryTheme {
	const defaultTheme = useStoryThemeForCurrentMode(DEFAULT_STORY_THEME_PAIR)!;
	return useActiveStoryTheme() ?? defaultTheme;
}

function buildFrameDocument(app: StoryApp, theme: StoryTheme, fitsContent: boolean): { html: string; channel: string } {
	const channel = randomUUID();
	const html = buildStoryFrameDocument({
		app,
		styles: [INLINE_PAGE_STYLES],
		theme,
		state: EMPTY_STORY_STATE_SNAPSHOT,
		runtime: storyRuntimeLocation(),
		channel,
		fitsContent,
	});
	return { html, channel };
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
