import { createFileRoute, Outlet, useNavigate } from '@tanstack/react-router';
import { useCallback, useState } from 'react';

import { AppIssueReporter } from '@/components/app-issue-reporter';
import { ChartSeriesPalette } from '@/components/chart-series-palette';
import { CloudBillingAccessBanner } from '@/components/cloud-billing-access-banner';
import { CommandMenu } from '@/components/command-menu';
import { GithubStarPrompt } from '@/components/github-star-prompt';
import { GroupImpersonationBanner } from '@/components/group-impersonation';
import { KeyboardShortcutsDialog } from '@/components/keyboard-shortcuts-dialog';
import { lucideIconQueryOptions } from '@/components/lucide-icon-by-name';
import { PageLoader } from '@/components/page-loader';
import { Sidebar } from '@/components/sidebar';
import { TrialStartedDialogController } from '@/components/trial-started-dialog';
import { WrappedNudgeDialogController } from '@/components/wrapped-nudge-dialog';
import { CommandMenuCallbackProvider, useCommandMenuCallback } from '@/contexts/command-menu-callback';
import { SidebarProvider, useSidebar } from '@/contexts/sidebar';
import { useTheme } from '@/contexts/theme.provider';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { usePermissions } from '@/hooks/use-permissions';
import { queryClient, trpc } from '@/main';
import { requestChatInputFocus } from '@/stores/chat-input-focus';
import { useOpenChatSettle } from '@/stores/open-chat-settle';

export const Route = createFileRoute('/_sidebar-layout')({
	loader: preloadProjectCustomizations,
	pendingComponent: PageLoader,
	pendingMs: 0,
	pendingMinMs: 0,
	component: RouteComponent,
});

/** Preloads the project's menu while kicking off non-critical theme and dynamic icon loads in the background. */
async function preloadProjectCustomizations() {
	void queryClient.prefetchQuery(trpc.storyTheme.getActive.queryOptions());
	const [project, menu] = await Promise.all([
		queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions()).catch(() => null),
		queryClient.ensureQueryData(trpc.sidebarMenu.get.queryOptions()).catch(() => null),
	]);
	if (!project) {
		return;
	}
	const iconNames = menu?.entries.flatMap((entry) => (entry.icon ? [entry.icon] : [])) ?? [];
	for (const name of iconNames) {
		void queryClient.prefetchQuery(lucideIconQueryOptions(name));
	}
}

function RouteComponent() {
	return (
		<CommandMenuCallbackProvider>
			<SidebarProvider>
				<SidebarLayoutContent />
			</SidebarProvider>
		</CommandMenuCallbackProvider>
	);
}

function SidebarLayoutContent() {
	const [keyboardShortcutsOpen, setKeyboardShortcutsOpen] = useState(false);

	return (
		<>
			<ChartSeriesPalette />
			<GlobalShortcuts onOpenKeyboardShortcuts={() => setKeyboardShortcutsOpen(true)} />
			<Sidebar />
			<CommandMenu onOpenKeyboardShortcuts={() => setKeyboardShortcutsOpen(true)} />
			<KeyboardShortcutsDialog open={keyboardShortcutsOpen} onOpenChange={setKeyboardShortcutsOpen} />
			<TrialStartedDialogController />
			<WrappedNudgeDialogController />
			<GithubStarPrompt />
			<AppIssueReporter />
			<div className='flex min-h-0 min-w-0 flex-1 flex-col'>
				<GroupImpersonationBanner />
				<CloudBillingAccessBanner />
				<div className='flex min-h-0 min-w-0 flex-1'>
					<Outlet />
				</div>
			</div>
		</>
	);
}

function GlobalShortcuts({ onOpenKeyboardShortcuts }: { onOpenKeyboardShortcuts: () => void }) {
	const navigate = useNavigate();
	const { toggle } = useSidebar();
	const { theme, setTheme } = useTheme();
	const { fire: openCommandMenu } = useCommandMenuCallback();
	const { canStartNewChat } = usePermissions();
	const settleOpenChat = useOpenChatSettle();

	const startNewChat = useCallback(() => {
		navigate({ to: '/' });
		requestChatInputFocus();
	}, [navigate]);
	const navigateStories = useCallback(
		() => navigate({ to: '/stories', search: { folderId: null, view: undefined } }),
		[navigate],
	);
	const toggleTheme = useCallback(() => {
		setTheme(theme === 'light' ? 'dark' : 'light');
	}, [theme, setTheme]);

	useKeyboardShortcuts({
		'toggle-sidebar': toggle,
		'command-menu': openCommandMenu,
		'toggle-theme': toggleTheme,
		'new-chat': canStartNewChat ? startNewChat : undefined,
		'settle-chat': settleOpenChat ?? undefined,
		'go-to-stories': navigateStories,
		'keyboard-help': onOpenKeyboardShortcuts,
	});

	return null;
}
