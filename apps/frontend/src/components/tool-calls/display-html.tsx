import { useQuery } from '@tanstack/react-query';
import { useCallback, useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { ToolCallWrapper } from './tool-call-wrapper';
import { VisualizationSkeleton } from './visualization-skeleton';
import type { ToolCallComponentProps } from '.';
import type { StoryApp } from '@nao/shared/story-app';
import type { CustomStoryRuntimeError } from '@/components/custom-story/custom-story-frame';
import type { CustomStoryDataSource } from '@/components/custom-story/story-data-options';
import { useActiveStoryTheme } from '@/components/custom-story/custom-story-body';
import { CustomStoryFrame } from '@/components/custom-story/custom-story-frame';
import { useOptionalAgentContext } from '@/contexts/agent.provider';
import { isToolSettled } from '@/lib/ai';
import { trpc } from '@/main';

const INITIAL_HEIGHT = 240;
const MIN_HEIGHT = 80;
const MAX_HEIGHT = 720;

/** The page grows with its content and leaves the chat's own padding around it. */
const INLINE_STYLES = ['html,body,#root{min-height:0}body{padding:12px 16px}'];

export const DisplayHtmlToolCall = ({ toolPart }: ToolCallComponentProps<'display_html'>) => {
	const { input, output } = toolPart;
	const chatId = useOptionalAgentContext()?.chatId;

	if (output?.error) {
		return (
			<ToolCallWrapper defaultExpanded title='Could not display the asset'>
				<div className='whitespace-pre-wrap p-4 text-sm text-red-400'>{output.error}</div>
			</ToolCallWrapper>
		);
	}
	if (!output?.app || !chatId) {
		return isToolSettled(toolPart) ? null : <VisualizationSkeleton label={input?.title ?? 'Building the asset'} />;
	}
	return <HtmlAsset chatId={chatId} title={input?.title ?? ''} app={output.app} />;
};

function HtmlAsset({ chatId, title, app }: { chatId: string; title: string; app: StoryApp }) {
	const { data: activeTheme } = useQuery(trpc.storyTheme.getActive.queryOptions());
	const theme = useActiveStoryTheme(activeTheme?.theme);
	const stableApp = useStableApp(app);
	const dataSource = useMemo<CustomStoryDataSource>(() => ({ kind: 'chat', chatId }), [chatId]);
	const [height, setHeight] = useState(INITIAL_HEIGHT);
	const [runtimeError, setRuntimeError] = useState<CustomStoryRuntimeError | null>(null);
	const handleResize = useCallback((contentHeight: number) => {
		setHeight(Math.min(MAX_HEIGHT, Math.max(MIN_HEIGHT, contentHeight)));
	}, []);

	return (
		<div className='group/asset my-4 -mx-3 flex flex-col overflow-clip rounded-lg border border-transparent transition-colors duration-150 hover:border-border'>
			{title && <span className='px-3 pt-2 text-sm font-medium text-foreground'>{title}</span>}
			<div style={{ height }}>
				<CustomStoryFrame
					dataSource={dataSource}
					app={stableApp}
					styles={INLINE_STYLES}
					theme={theme}
					persistState={false}
					forwardHostKeys={false}
					label={title || 'Asset'}
					onResize={handleResize}
					onError={setRuntimeError}
				/>
			</div>
			{runtimeError && <AssetErrorBanner title={title} error={runtimeError} />}
		</div>
	);
}

function AssetErrorBanner({ title, error }: { title: string; error: CustomStoryRuntimeError }) {
	const agent = useOptionalAgentContext();
	const askToFix = () => {
		void agent?.queueOrSendMessage({
			text: `The "${title}" asset fails in the browser with: ${error.message}\nFix it.`,
		});
	};

	return (
		<div className='flex items-center gap-2 border-t bg-red-500/5 px-3 py-2 text-xs text-red-600 dark:text-red-400'>
			<span className='min-w-0 flex-1 truncate' title={error.message}>
				{error.message}
			</span>
			{agent && !agent.isReadonly && (
				<Button variant='secondary' size='sm' disabled={agent.isRunning} onClick={askToFix}>
					Fix with nao
				</Button>
			)}
		</div>
	);
}

/** Streaming rebuilds the message parts; reloading the frame for an identical page would flash it. */
function useStableApp(app: StoryApp): StoryApp {
	const pageShell = app.kind === 'html' ? app.pageShell : null;
	// eslint-disable-next-line react-hooks/exhaustive-deps
	return useMemo(() => app, [app.kind, app.bundle, pageShell]);
}
