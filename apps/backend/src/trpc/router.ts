import { wrappedRoutes } from '../wrapped/wrapped.routes';
import { accountRoutes } from './account.routes';
import { analyticsEventRoutes } from './analytics-event.routes';
import { apiKeyRoutes } from './api-key.routes';
import { authConfigRoutes } from './auth-config.routes';
import { automationRoutes } from './automation.routes';
import { billingRoutes } from './billing.routes';
import { brandingRoutes } from './branding.routes';
import { budgetRoutes } from './budget.routes';
import { chartRoutes } from './chart.routes';
import { chartPluginRoutes } from './chart-plugin.routes';
import { chatRoutes } from './chat.routes';
import { chatForkRoutes } from './chat-fork.routes';
import { chatReviewRoutes } from './chat-review.routes';
import { citationRoutes } from './citation.routes';
import { contextExplorerRoutes } from './context-explorer.routes';
import { contextRecommendationRoutes } from './context-recommendation.routes';
import { customStoryViewerRoutes } from './custom-story-viewer.routes';
import { dbtChartsRoutes } from './dbt-charts.routes';
import { decisionRoutes } from './decision.routes';
import { embedRoutes } from './embed.routes';
import { favoriteRoutes } from './favorite.routes';
import { feedbackRoutes } from './feedback.routes';
import { githubRoutes } from './github.routes';
import { gitlabRoutes } from './gitlab.routes';
import { licenseRoutes } from './license.routes';
import { logRoutes } from './log.routes';
import { mapRoutes } from './map.routes';
import { mcpRoutes } from './mcp.routes';
import { mcpAppRoutes } from './mcp-app.routes';
import { mcpEndpointRoutes } from './mcp-endpoint.routes';
import { mcpOAuthClientsRoutes } from './mcp-oauth-clients.routes';
import { memberBudgetRoutes } from './member-budget.routes';
import { memoryRoutes } from './memory.routes';
import { monitoringRoutes } from './monitoring.routes';
import { notificationRoutes } from './notification.routes';
import { onboardingRoutes } from './onboarding.routes';
import { organizationRoutes } from './organization.routes';
import { posthogRoutes } from './posthog.routes';
import { projectRoutes } from './project.routes';
import { projectSyncRoutes } from './project-sync.routes';
import { sandboxSecretRoutes } from './sandbox-secret.routes';
import { sharedChatRoutes } from './shared-chat.routes';
import { sharedStoryRoutes } from './shared-story.routes';
import { sidebarMenuRoutes } from './sidebar-menu.routes';
import { skillRoutes } from './skill.routes';
import { sqlRoutes } from './sql.routes';
import { standaloneCustomStoryRoutes } from './standalone-custom-story.routes';
import { storageRoutes } from './storage.routes';
import { storyRoutes } from './story.routes';
import { storyFolderRoutes } from './story-folder.routes';
import { storyGuestRoutes } from './story-guest.routes';
import { storyThemeRoutes } from './story-theme.routes';
import { supportRoutes } from './support.routes';
import { systemRoutes } from './system.routes';
import { testRunRoutes } from './test-run.routes';
import { transcribeRoutes } from './transcribe.routes';
import { router } from './trpc';
import { usageRoutes } from './usage.routes';
import { userRoutes } from './user.routes';
import { userGroupRoutes } from './user-group.routes';

export const trpcRouter = router({
	analyticsEvent: analyticsEventRoutes,
	billing: billingRoutes,
	branding: brandingRoutes,
	budget: budgetRoutes,
	memberBudget: memberBudgetRoutes,
	embed: embedRoutes,
	chart: chartRoutes,
	chartPlugin: chartPluginRoutes,
	chat: chatRoutes,
	map: mapRoutes,
	sql: sqlRoutes,
	sharedChat: sharedChatRoutes,
	sidebarMenu: sidebarMenuRoutes,
	customStoryViewer: customStoryViewerRoutes,
	dbtCharts: dbtChartsRoutes,
	standaloneCustomStory: standaloneCustomStoryRoutes,
	automation: automationRoutes,
	monitoring: monitoringRoutes,
	chatFork: chatForkRoutes,
	chatReview: chatReviewRoutes,
	citation: citationRoutes,
	contextExplorer: contextExplorerRoutes,
	contextRecommendation: contextRecommendationRoutes,
	favorite: favoriteRoutes,
	feedback: feedbackRoutes,
	github: githubRoutes,
	gitlab: gitlabRoutes,
	license: licenseRoutes,
	log: logRoutes,
	posthog: posthogRoutes,
	project: projectRoutes,
	projectSync: projectSyncRoutes,
	storage: storageRoutes,
	storyShare: sharedStoryRoutes,
	storyGuest: storyGuestRoutes,
	story: storyRoutes,
	storyFolder: storyFolderRoutes,
	storyTheme: storyThemeRoutes,
	usage: usageRoutes,
	user: userRoutes,
	userGroup: userGroupRoutes,
	wrapped: wrappedRoutes,
	memory: memoryRoutes,
	notification: notificationRoutes,
	onboarding: onboardingRoutes,
	organization: organizationRoutes,
	authConfig: authConfigRoutes,
	account: accountRoutes,
	apiKey: apiKeyRoutes,
	mcp: mcpRoutes,
	mcpApp: mcpAppRoutes,
	mcpEndpoint: mcpEndpointRoutes,
	mcpOAuthClients: mcpOAuthClientsRoutes,
	sandboxSecret: sandboxSecretRoutes,
	support: supportRoutes,
	system: systemRoutes,
	skill: skillRoutes,
	testRun: testRunRoutes,
	transcribe: transcribeRoutes,
	decision: decisionRoutes,
});

export type TrpcRouter = typeof trpcRouter;
