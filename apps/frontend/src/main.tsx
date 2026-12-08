import './styles.css';
import 'katex/dist/katex.min.css';
import { StrictMode } from 'react';
import { createTRPCClient, httpBatchLink, loggerLink } from '@trpc/client';
import { createTRPCOptionsProxy } from '@trpc/tanstack-react-query';
import { RouterProvider, createRouter } from '@tanstack/react-router';
import ReactDOM from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import superjson from 'superjson';
import { PostHogProvider } from './contexts/posthog.provider';
import { ThemeProvider } from './contexts/theme.provider';
import { LocaleProvider } from './contexts/locale.provider';
import { McpProvider } from './contexts/mcp';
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
import { reloadOnStaleChunkError } from './lib/stale-chunk-reload';
import { routeTree } from './routeTree.gen';
import reportWebVitals from './reportWebVitals';
import type { TrpcRouter } from '@nao/backend/trpc';

reloadOnStaleChunkError();

// Register the router instance for type safety
declare module '@tanstack/react-router' {
	interface Register {
		router: typeof router;
	}
	interface HistoryState {
		fromMessageSend?: boolean;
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

/** TRPC client for typed requests to the backend */
export const trpcClient = createTRPCClient<TrpcRouter>({
	links: [
		loggerLink({
			enabled: (opts) => import.meta.env.DEV || (opts.direction === 'down' && opts.result instanceof Error),
		}),
		activeOrganizationRecovery.link,
		httpBatchLink({
			url: '/api/trpc',
			transformer: superjson,
			maxURLLength: 4000,
			headers({ opList }) {
				const activeProjectId = getActiveProjectId();
				const activeOrganizationId = getActiveOrganizationId();
				activeOrganizationRecovery.trackRequests(
					opList.map((operation) => operation.id),
					{ organizationId: activeOrganizationId, projectId: activeProjectId },
				);
				return {
					...getProjectRequestHeaders(),
					...(activeOrganizationId ? { 'x-nao-organization-id': activeOrganizationId } : {}),
				};
			},
		}),
	],
});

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
				<LocaleProvider>
					<ThemeProvider>
						<QueryClientProvider client={queryClient}>
							<McpProvider>
								<PostHogProvider>
									<TooltipProvider>
										<RouterProvider router={router} />
									</TooltipProvider>
								</PostHogProvider>
							</McpProvider>
						</QueryClientProvider>
					</ThemeProvider>
				</LocaleProvider>
			</AppErrorBoundary>
		</StrictMode>,
	);
}

// If you want to start measuring performance in your app, pass a function
// to log results (for example: reportWebVitals(console.log))
// or send to an analytics endpoint. Learn more: https://bit.ly/CRA-vitals
reportWebVitals();
