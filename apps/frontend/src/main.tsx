import './styles.css';
import { StrictMode } from 'react';
import { createTRPCClient, httpBatchStreamLink, httpLink, loggerLink, splitLink } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
import { RouterProvider, createRouter } from '@tanstack/react-router';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import superjson from 'superjson';
import { PostHogProvider } from './contexts/posthog.provider';
import { ThemeProvider } from './contexts/theme.provider';
import { AppErrorBoundary } from './components/app-error-boundary';
import { RouterErrorPage } from './components/route-error-page';
import { TooltipProvider } from './components/ui/tooltip';
import { getActiveOrganizationId, subscribeToExternalActiveOrganizationChanges } from './lib/active-organization';
import { createActiveOrganizationRecovery } from './lib/active-organization-recovery';
import {
	getActiveProjectId,
	getProjectRequestHeaders,
	subscribeToExternalActiveProjectChanges,
} from './lib/active-project';
import { getMcpAppAuthorizationHeader } from './lib/mcp-app-session';
import { trackPageUnload } from './lib/page-unload';
import { reloadOnStaleChunkError } from './lib/stale-chunk-reload';
import { routeTree } from './routeTree.gen';
import reportWebVitals from './reportWebVitals';
import type { InboxSearch } from './lib/inbox-actions';
import type { Operation } from '@trpc/client';
import type { TrpcRouter } from '@nao/backend/trpc';

reloadOnStaleChunkError();
trackPageUnload();

// Register the router instance for type safety
declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router;
	}
	interface HistoryState {
		fromMessageSend?: boolean;
		fromInbox?: InboxSearch;
		openStorySlug?: string;
	}
}

// Create a new router instance
const router = createRouter({
	routeTree,
	context: {},
	defaultPreload: 'intent',
	scrollRestoration: true,
	defaultStructuralSharing: true,
	defaultPreloadStaleTime: 0,
	defaultErrorComponent: RouterErrorPage,
});

/** Query client for state management */
export const queryClient = new QueryClient({
	defaultOptions: {
		queries: {
			retry: false,
			staleTime: 5 * 60 * 1000, // 5 minutes
		},
	},
});

const followSelectionOfAnotherTab = () => {
	void queryClient.invalidateQueries();
	void router.invalidate();
};
subscribeToExternalActiveProjectChanges(followSelectionOfAnotherTab);
subscribeToExternalActiveOrganizationChanges(followSelectionOfAnotherTab);

const activeOrganizationRecovery = createActiveOrganizationRecovery({
	invalidateQueries: () => void queryClient.invalidateQueries(),
	invalidateRouter: () => void router.invalidate(),
});

/** A streamed response sends its headers before the procedure runs, so a procedure setting a cookie needs a plain one. */
const COOKIE_SETTING_PROCEDURES = new Set(['storyGuest.verifyCode']);

/** TRPC client for typed requests to the backend */
export const trpcClient = createTRPCClient<TrpcRouter>({
	links: [
		loggerLink({
			enabled: (opts) => import.meta.env.DEV || (opts.direction === 'down' && opts.result instanceof Error),
		}),
		activeOrganizationRecovery.link,
		splitLink({
			condition: (operation) => COOKIE_SETTING_PROCEDURES.has(operation.path),
			true: httpLink({
				url: '/api/trpc',
				transformer: superjson,
				headers: ({ op }) => getRequestHeaders([op]),
			}),
			false: httpBatchStreamLink({
				url: '/api/trpc',
				transformer: superjson,
				maxURLLength: 4000,
				headers: ({ opList }) => getRequestHeaders(opList),
			}),
		}),
	],
});

function getRequestHeaders(operations: Operation[]) {
	const activeProjectId = getActiveProjectId();
	const activeOrganizationId = getActiveOrganizationId();
	activeOrganizationRecovery.trackRequests(
		operations.map((operation) => operation.id),
		{ organizationId: activeOrganizationId, projectId: activeProjectId },
	);
	return {
		...getMcpAppAuthorizationHeader(),
		...getProjectRequestHeaders(),
		...(activeOrganizationId ? { 'x-nao-organization-id': activeOrganizationId } : {}),
	};
}

/** TRPC proxy that uses the trpc and query client */
export const trpc = createTRPCOptionsProxy<TrpcRouter>({
	client: trpcClient,
	queryClient,
});

// Render the app
const rootElement = document.getElementById('app')!;
if (!rootElement.innerHTML) {
	const root = ReactDOM.createRoot(rootElement);
	root.render(
		<StrictMode>
			<AppErrorBoundary>
				<ThemeProvider>
					<QueryClientProvider client={queryClient}>
						<PostHogProvider>
							<TooltipProvider>
								<RouterProvider router={router} />
							</TooltipProvider>
						</PostHogProvider>
					</QueryClientProvider>
				</ThemeProvider>
			</AppErrorBoundary>
		</StrictMode>,
	);
}

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
