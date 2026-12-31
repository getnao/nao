import type { WithOpenedSecrets } from '../types/stored-secret';
import dbConfig, { Dialect } from './dbConfig';
import * as pgSchema from './pg-schema';
import * as sqliteSchema from './sqlite-schema';

export type { AgentSettings } from '../types/agent-settings';

const allSchema = dbConfig.dialect === Dialect.Postgres ? pgSchema : sqliteSchema;

export type NewUser = typeof sqliteSchema.user.$inferInsert;
export type User = typeof sqliteSchema.user.$inferSelect;

export type DBUserPreference = typeof sqliteSchema.userPreference.$inferSelect;
export type NewUserPreference = typeof sqliteSchema.userPreference.$inferInsert;

export type NewAccount = typeof sqliteSchema.account.$inferInsert;
export type Account = typeof sqliteSchema.account.$inferSelect;

export type NewChat = typeof sqliteSchema.chat.$inferInsert;
export type DBChat = typeof sqliteSchema.chat.$inferSelect;

export type DBChatMessage = typeof sqliteSchema.chatMessage.$inferSelect;
export type NewChatMessage = typeof sqliteSchema.chatMessage.$inferInsert;

export type DBMessagePart = typeof sqliteSchema.messagePart.$inferSelect;
export type NewMessagePart = typeof sqliteSchema.messagePart.$inferInsert;

export type MessageFeedback = typeof sqliteSchema.messageFeedback.$inferSelect;
export type NewMessageFeedback = typeof sqliteSchema.messageFeedback.$inferInsert;

export type DBProject = typeof sqliteSchema.project.$inferSelect;
export type NewProject = typeof sqliteSchema.project.$inferInsert;

export type DBProjectWarehouseCredentials = typeof sqliteSchema.projectWarehouseCredentials.$inferSelect;
export type NewProjectWarehouseCredentials = typeof sqliteSchema.projectWarehouseCredentials.$inferInsert;

export type DBWarehouseProvisioningJob = typeof sqliteSchema.warehouseProvisioningJob.$inferSelect;
export type NewWarehouseProvisioningJob = typeof sqliteSchema.warehouseProvisioningJob.$inferInsert;

export type DBWarehouseConnectionCheck = typeof sqliteSchema.warehouseConnectionCheck.$inferSelect;
export type NewWarehouseConnectionCheck = typeof sqliteSchema.warehouseConnectionCheck.$inferInsert;

export type DBProjectMember = typeof sqliteSchema.projectMember.$inferSelect;
export type NewProjectMember = typeof sqliteSchema.projectMember.$inferInsert;

export type DBUserGroup = typeof sqliteSchema.userGroup.$inferSelect;
export type NewUserGroup = typeof sqliteSchema.userGroup.$inferInsert;

export type DBUserGroupMember = typeof sqliteSchema.userGroupMember.$inferSelect;
export type NewUserGroupMember = typeof sqliteSchema.userGroupMember.$inferInsert;

export type DBProjectWhatsappLink = typeof sqliteSchema.projectWhatsappLink.$inferSelect;
export type NewProjectWhatsappLink = typeof sqliteSchema.projectWhatsappLink.$inferInsert;

export type DBProjectDiscordLink = typeof sqliteSchema.projectDiscordLink.$inferSelect;
export type NewProjectDiscordLink = typeof sqliteSchema.projectDiscordLink.$inferInsert;

export type StoredProjectLlmConfig = typeof sqliteSchema.projectLlmConfig.$inferSelect;
/** With its secrets decrypted, as the queries return it. */
export type DBProjectLlmConfig = WithOpenedSecrets<StoredProjectLlmConfig>;
export type NewProjectLlmConfig = WithOpenedSecrets<typeof sqliteSchema.projectLlmConfig.$inferInsert>;

export type StoredProjectDecisionConfig = typeof sqliteSchema.projectDecisionConfig.$inferSelect;
/** With its secrets decrypted, as the queries return it. */
export type DBProjectDecisionConfig = WithOpenedSecrets<StoredProjectDecisionConfig>;
export type NewProjectDecisionConfig = WithOpenedSecrets<typeof sqliteSchema.projectDecisionConfig.$inferInsert>;

export type DBOrganization = typeof sqliteSchema.organization.$inferSelect;
export type NewOrganization = typeof sqliteSchema.organization.$inferInsert;

export type DBSsoProvider = typeof sqliteSchema.ssoProvider.$inferSelect;
export type NewSsoProvider = typeof sqliteSchema.ssoProvider.$inferInsert;

export type DBOrganizationBilling = typeof sqliteSchema.organizationBilling.$inferSelect;
export type NewOrganizationBilling = typeof sqliteSchema.organizationBilling.$inferInsert;

export type DBOrganizationSeatState = typeof sqliteSchema.organizationSeatState.$inferSelect;

export type DBStripeWebhookEvent = typeof sqliteSchema.stripeWebhookEvent.$inferSelect;
export type NewStripeWebhookEvent = typeof sqliteSchema.stripeWebhookEvent.$inferInsert;

export type DBOrgMember = typeof sqliteSchema.orgMember.$inferSelect;
export type NewOrgMember = typeof sqliteSchema.orgMember.$inferInsert;

export type DBProjectSavedPrompt = typeof sqliteSchema.projectSavedPrompt.$inferSelect;
export type NewProjectSavedPrompt = typeof sqliteSchema.projectSavedPrompt.$inferInsert;

export type DBAutomation = typeof sqliteSchema.automation.$inferSelect;
export type NewAutomation = typeof sqliteSchema.automation.$inferInsert;
export type DBAutomationRun = typeof sqliteSchema.automationRun.$inferSelect;
export type NewAutomationRun = typeof sqliteSchema.automationRun.$inferInsert;

export type DBMemory = typeof sqliteSchema.memories.$inferSelect;
export type DBNewMemory = typeof sqliteSchema.memories.$inferInsert;

export type DBSharedChat = typeof sqliteSchema.sharedChat.$inferSelect;
export type NewSharedChat = typeof sqliteSchema.sharedChat.$inferInsert;

export type DBSharedChatAccess = typeof sqliteSchema.sharedChatAccess.$inferSelect;
export type NewSharedChatAccess = typeof sqliteSchema.sharedChatAccess.$inferInsert;

export type ChatVisibility = DBSharedChat['visibility'];

export type DBSharedStory = typeof sqliteSchema.sharedStory.$inferSelect;
export type NewSharedStory = typeof sqliteSchema.sharedStory.$inferInsert;

export type DBSharedStoryAccess = typeof sqliteSchema.sharedStoryAccess.$inferSelect;
export type NewSharedStoryAccess = typeof sqliteSchema.sharedStoryAccess.$inferInsert;

export type DBSharedStoryGroupAccess = typeof sqliteSchema.sharedStoryGroupAccess.$inferSelect;
export type NewSharedStoryGroupAccess = typeof sqliteSchema.sharedStoryGroupAccess.$inferInsert;

export type DBSharedStoryGuest = typeof sqliteSchema.sharedStoryGuest.$inferSelect;
export type NewSharedStoryGuest = typeof sqliteSchema.sharedStoryGuest.$inferInsert;

export type DBSharedStoryGuestChallenge = typeof sqliteSchema.sharedStoryGuestChallenge.$inferSelect;
export type NewSharedStoryGuestChallenge = typeof sqliteSchema.sharedStoryGuestChallenge.$inferInsert;

export type StoryVisibility = DBSharedStory['visibility'];

export type DBStory = typeof sqliteSchema.story.$inferSelect;
export type NewStory = typeof sqliteSchema.story.$inferInsert;

export type DBStoryVersion = typeof sqliteSchema.storyVersion.$inferSelect;
export type NewStoryVersion = typeof sqliteSchema.storyVersion.$inferInsert;

export type DBStoryFileBlob = typeof sqliteSchema.storyFileBlob.$inferSelect;
export type NewStoryFileBlob = typeof sqliteSchema.storyFileBlob.$inferInsert;

export type DBStoryFile = typeof sqliteSchema.storyFile.$inferSelect;
export type NewStoryFile = typeof sqliteSchema.storyFile.$inferInsert;

export type DBStoryDraftFile = typeof sqliteSchema.storyDraftFile.$inferSelect;
export type NewStoryDraftFile = typeof sqliteSchema.storyDraftFile.$inferInsert;
export type DBStoryEditLock = typeof sqliteSchema.storyEditLock.$inferSelect;

export type DBStoryBundle = typeof sqliteSchema.storyBundle.$inferSelect;
export type NewStoryBundle = typeof sqliteSchema.storyBundle.$inferInsert;

export type DBStoryDataCache = typeof sqliteSchema.storyDataCache.$inferSelect;
export type NewStoryDataCache = typeof sqliteSchema.storyDataCache.$inferInsert;
export type DBStoryFilterOptionsCache = typeof sqliteSchema.storyFilterOptionsCache.$inferSelect;

export type DBStoryViewerDataCache = typeof sqliteSchema.storyViewerDataCache.$inferSelect;
export type NewStoryViewerDataCache = typeof sqliteSchema.storyViewerDataCache.$inferInsert;

export type DBStoryAppState = typeof sqliteSchema.storyAppState.$inferSelect;
export type NewStoryAppState = typeof sqliteSchema.storyAppState.$inferInsert;

export type DBActivity = typeof sqliteSchema.activity.$inferSelect;
export type NewActivity = typeof sqliteSchema.activity.$inferInsert;
export type ActivityType = DBActivity['type'];
export type ActivityStatus = DBActivity['status'];
export type ActivityTrigger = DBActivity['trigger'];

export type DBUserSkill = typeof sqliteSchema.userSkill.$inferSelect;
export type NewUserSkill = typeof sqliteSchema.userSkill.$inferInsert;

export type DBNotification = typeof sqliteSchema.notification.$inferSelect;
export type NewNotification = typeof sqliteSchema.notification.$inferInsert;

export type DBNotificationUnsubscribe = typeof sqliteSchema.notificationUnsubscribe.$inferSelect;
export type NewNotificationUnsubscribe = typeof sqliteSchema.notificationUnsubscribe.$inferInsert;

export type DBStoryDelivery = typeof sqliteSchema.storyDelivery.$inferSelect;
export type NewStoryDelivery = typeof sqliteSchema.storyDelivery.$inferInsert;

export type DBProjectProviderBudget = typeof sqliteSchema.projectProviderBudget.$inferSelect;
export type NewProjectProviderBudget = typeof sqliteSchema.projectProviderBudget.$inferInsert;

export type DBProjectMemberBudgetSettings = typeof sqliteSchema.projectMemberBudgetSettings.$inferSelect;
export type NewProjectMemberBudgetSettings = typeof sqliteSchema.projectMemberBudgetSettings.$inferInsert;

export type DBProjectMemberBudget = typeof sqliteSchema.projectMemberBudget.$inferSelect;
export type NewProjectMemberBudget = typeof sqliteSchema.projectMemberBudget.$inferInsert;

export type DBProjectGroupBudget = typeof sqliteSchema.projectGroupBudget.$inferSelect;
export type NewProjectGroupBudget = typeof sqliteSchema.projectGroupBudget.$inferInsert;

export type DBProjectGroupSharedBudget = typeof sqliteSchema.projectGroupSharedBudget.$inferSelect;
export type NewProjectGroupSharedBudget = typeof sqliteSchema.projectGroupSharedBudget.$inferInsert;

export type DBMemberBudgetNotification = typeof sqliteSchema.memberBudgetNotification.$inferSelect;
export type NewMemberBudgetNotification = typeof sqliteSchema.memberBudgetNotification.$inferInsert;

export type DBBudgetNotification = typeof sqliteSchema.budgetNotification.$inferSelect;
export type NewBudgetNotification = typeof sqliteSchema.budgetNotification.$inferInsert;

export type DBLlmInference = typeof sqliteSchema.llmInference.$inferSelect;
export type NewLlmInference = typeof sqliteSchema.llmInference.$inferInsert;

export type DBCreditWallet = typeof sqliteSchema.creditWallet.$inferSelect;
export type NewCreditWallet = typeof sqliteSchema.creditWallet.$inferInsert;

export type DBCreditGrantPolicy = typeof sqliteSchema.creditGrantPolicy.$inferSelect;
export type NewCreditGrantPolicy = typeof sqliteSchema.creditGrantPolicy.$inferInsert;

export type DBCreditGrantCandidate = typeof sqliteSchema.creditGrantCandidate.$inferSelect;
export type NewCreditGrantCandidate = typeof sqliteSchema.creditGrantCandidate.$inferInsert;

export type DBCreditLedger = typeof sqliteSchema.creditLedger.$inferSelect;
export type NewCreditLedger = typeof sqliteSchema.creditLedger.$inferInsert;

export type DBManagedAiUsage = typeof sqliteSchema.managedAiUsage.$inferSelect;
export type NewManagedAiUsage = typeof sqliteSchema.managedAiUsage.$inferInsert;

export type DBContextRecommendationRun = typeof sqliteSchema.contextRecommendationRun.$inferSelect;
export type NewContextRecommendationRun = typeof sqliteSchema.contextRecommendationRun.$inferInsert;

export type DBContextRecommendationConfig = typeof sqliteSchema.contextRecommendationConfig.$inferSelect;
export type NewContextRecommendationConfig = typeof sqliteSchema.contextRecommendationConfig.$inferInsert;

export type DBContextBranchOwnership = typeof sqliteSchema.contextBranchOwnership.$inferSelect;
export type NewContextBranchOwnership = typeof sqliteSchema.contextBranchOwnership.$inferInsert;

export type DBContextRecommendation = typeof sqliteSchema.contextRecommendation.$inferSelect;
export type NewContextRecommendation = typeof sqliteSchema.contextRecommendation.$inferInsert;

export type DBContextRecommendationLinkedFeedback =
	typeof sqliteSchema.contextRecommendationLinkedFeedback.$inferSelect;
export type NewContextRecommendationLinkedFeedback =
	typeof sqliteSchema.contextRecommendationLinkedFeedback.$inferInsert;

export type DBTestRun = typeof sqliteSchema.testRun.$inferSelect;
export type NewTestRun = typeof sqliteSchema.testRun.$inferInsert;

export type DBTestRunResult = typeof sqliteSchema.testRunResult.$inferSelect;
export type NewTestRunResult = typeof sqliteSchema.testRunResult.$inferInsert;

export type DBContextDraftFile = typeof sqliteSchema.contextDraftFile.$inferSelect;

export type DBLog = typeof sqliteSchema.log.$inferSelect;
export type NewLog = typeof sqliteSchema.log.$inferInsert;

export type DBMcpCallLog = typeof sqliteSchema.mcpCallLog.$inferSelect;
export type NewMcpCallLog = typeof sqliteSchema.mcpCallLog.$inferInsert;

export type DBMcpQueryData = typeof sqliteSchema.mcpQueryData.$inferSelect;
export type NewMcpQueryData = typeof sqliteSchema.mcpQueryData.$inferInsert;

export type DBMcpChartEmbed = typeof sqliteSchema.mcpChartEmbed.$inferSelect;
export type NewMcpChartEmbed = typeof sqliteSchema.mcpChartEmbed.$inferInsert;

export type DBMcpMapEmbed = typeof sqliteSchema.mcpMapEmbed.$inferSelect;
export type NewMcpMapEmbed = typeof sqliteSchema.mcpMapEmbed.$inferInsert;

export type DBMessageImage = typeof sqliteSchema.messageImage.$inferSelect;
export type NewMessageImage = typeof sqliteSchema.messageImage.$inferInsert;

export type DBApiKey = typeof sqliteSchema.apiKey.$inferSelect;
export type NewApiKey = typeof sqliteSchema.apiKey.$inferInsert;

export type DBMcpAppSession = typeof sqliteSchema.mcpAppSession.$inferSelect;

export type DBScheduledJob = typeof sqliteSchema.scheduledJob.$inferSelect;
export type NewScheduledJob = typeof sqliteSchema.scheduledJob.$inferInsert;
export type ScheduledJobStatus = DBScheduledJob['status'];

export type DBKeyedLock = typeof sqliteSchema.keyedLock.$inferSelect;
export type NewKeyedLock = typeof sqliteSchema.keyedLock.$inferInsert;

export type DBProjectStoryTheme = typeof sqliteSchema.projectStoryTheme.$inferSelect;
export type NewProjectStoryTheme = typeof sqliteSchema.projectStoryTheme.$inferInsert;

export type DBBrandingConfig = typeof sqliteSchema.brandingConfig.$inferSelect;
export type NewBrandingConfig = typeof sqliteSchema.brandingConfig.$inferInsert;

export type DBFavorite = typeof sqliteSchema.favorite.$inferSelect;
export type NewFavorite = typeof sqliteSchema.favorite.$inferInsert;

export type DBAnalyticsEvent = typeof sqliteSchema.analyticsEvent.$inferSelect;
export type NewAnalyticsEvent = typeof sqliteSchema.analyticsEvent.$inferInsert;

export type DBStoryFolder = typeof sqliteSchema.storyFolder.$inferSelect;
export type NewStoryFolder = typeof sqliteSchema.storyFolder.$inferInsert;

export type DBStoryFolderItem = typeof sqliteSchema.storyFolderItem.$inferSelect;
export type NewStoryFolderItem = typeof sqliteSchema.storyFolderItem.$inferInsert;

export type StoryFeedback = typeof sqliteSchema.storyFeedback.$inferSelect;
export type NewStoryFeedback = typeof sqliteSchema.storyFeedback.$inferInsert;

export type DBMcpOAuthClient = typeof sqliteSchema.mcpOAuthClient.$inferSelect;
export type NewMcpOAuthClient = typeof sqliteSchema.mcpOAuthClient.$inferInsert;

export type DBMcpUserToken = typeof sqliteSchema.mcpUserToken.$inferSelect;
export type NewMcpUserToken = typeof sqliteSchema.mcpUserToken.$inferInsert;

export type DBSandboxSecret = typeof sqliteSchema.sandboxSecret.$inferSelect;
export type NewSandboxSecret = typeof sqliteSchema.sandboxSecret.$inferInsert;

export default allSchema as typeof sqliteSchema;
