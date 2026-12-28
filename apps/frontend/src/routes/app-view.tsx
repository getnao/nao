import { useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Outlet, useBlocker, useLocation, useNavigate, useRouter } from '@tanstack/react-router';
import { ArrowLeft } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';

import type { McpAppHostFeatures } from '@/lib/mcp-app-session';
import { Button } from '@/components/ui/button';
import { Spinner } from '@/components/ui/spinner';
import { openLinkInHost, tellHostAboutStorySave } from '@/lib/mcp-app-host';
import { setMcpAppSession, takeEntryFromLocation, useMcpAppViewer } from '@/lib/mcp-app-session';
import { trpc } from '@/main';

export const Route = createFileRoute('/app-view')({
	component: McpAppLayout,
});

const EXPIRED_MESSAGE = 'This nao session has ended. Open nao again from the conversation.';

function McpAppLayout() {
	const viewer = useMcpAppViewer();
	const [hasExpired, setHasExpired] = useState(false);
	const host = useRef<McpAppHostFeatures>({ canAsk: false, canDownload: false });
	const exchange = useMutation(
		trpc.mcpApp.exchangeEntryCode.mutationOptions({
			onSuccess: ({ token, expiresAt, user, projectId }) => {
				setMcpAppSession({ token, viewer: user, projectId, host: host.current });
				window.setTimeout(() => endSession(setHasExpired), new Date(expiresAt).getTime() - Date.now());
			},
		}),
	);
	const { mutate } = exchange;

	useEffect(() => {
		const entry = takeEntryFromLocation();
		if (entry.code) {
			host.current = entry.host;
			mutate({ code: entry.code });
		}
	}, [mutate]);

	if (viewer) {
		return <McpAppFrame />;
	}
	if (exchange.isPending) {
		return (
			<div className='flex h-screen items-center justify-center'>
				<Spinner />
			</div>
		);
	}
	return (
		<div className='flex h-screen items-center justify-center px-4 text-center text-sm text-muted-foreground'>
			{hasExpired ? EXPIRED_MESSAGE : (exchange.error?.message ?? EXPIRED_MESSAGE)}
		</div>
	);
}

/** Keeps the view on story pages: another story of the project opens here, the rest of nao in a new tab. */
function McpAppFrame() {
	const navigate = useNavigate();
	const router = useRouter();
	const [entryStoryId] = useState(() => storyIdOfPath(window.location.pathname));
	const currentStoryId = useLocation({ select: (location) => storyIdOfPath(location.pathname) });
	useTellHostAboutStorySaves(currentStoryId);

	useBlocker({
		shouldBlockFn: ({ next }) => {
			if (next.pathname.startsWith('/app-view/')) {
				return false;
			}
			const storyId = storyIdOfPath(next.pathname);
			if (storyId) {
				window.setTimeout(() => navigate({ to: '/app-view/stories/$storyId', params: { storyId } }));
			} else {
				const search = router.options.stringifySearch(next.search);
				openLinkInHost(new URL(`${next.pathname}${search}`, window.location.origin).href);
			}
			return true;
		},
		enableBeforeUnload: false,
	});

	return (
		<div className='flex h-screen min-h-0 min-w-0 flex-1 flex-col bg-background text-foreground antialiased'>
			{entryStoryId && currentStoryId !== entryStoryId && (
				<div className='border-b px-2 py-1'>
					<Button
						variant='ghost'
						size='sm'
						onClick={() =>
							navigate({ to: '/app-view/stories/$storyId', params: { storyId: entryStoryId } })
						}
					>
						<ArrowLeft />
						Back to the story you opened
					</Button>
				</div>
			)}
			<Outlet />
		</div>
	);
}

/** Every save goes through the mutation cache, so the shown story's saves are told to the conversation from here. */
function useTellHostAboutStorySaves(storyId: string | null) {
	const queryClient = useQueryClient();
	useEffect(() => {
		if (!storyId) {
			return;
		}
		return queryClient.getMutationCache().subscribe((event) => {
			if (event.type === 'updated' && event.action.type === 'success') {
				tellHostAboutStorySave(event.mutation.options.mutationKey, storyId);
			}
		});
	}, [queryClient, storyId]);
}

function storyIdOfPath(pathname: string): string | null {
	return STORY_PATH.exec(pathname)?.[1] ?? null;
}

const STORY_PATH =
	/^(?:\/app-view)?\/stories\/(?:standalone\/)?([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/?$/i;

function endSession(setHasExpired: (hasExpired: boolean) => void) {
	setMcpAppSession(null);
	setHasExpired(true);
}
