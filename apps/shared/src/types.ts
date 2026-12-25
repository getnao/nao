import type { DocumentExtension } from './attachments';
import type { StoryBlockPart } from './story-parts';
import type { ValueFormat } from './tools/display-chart';

export type { StoryBlockPart, StoryBlockPartKind } from './story-parts';

export type UserRole = 'admin' | 'user' | 'viewer' | 'context_admin';

export const USER_ROLES = ['admin', 'user', 'viewer', 'context_admin'] as const satisfies readonly UserRole[];

/** Project roles available when editing organization members (org roles never include context_admin). */
export const ORG_MEMBER_ROLES = ['admin', 'user', 'viewer'] as const satisfies readonly UserRole[];

/** The data team reads every chat in replay, gets its feedback and reviews the answers users ask about. */
export function isDataTeamRole(role: UserRole | null | undefined): boolean {
	return role === 'admin' || role === 'context_admin';
}

/** `invited` until the user replaces their temporary password on first sign-in. */
export type MemberStatus = 'invited' | 'active';

export const USER_ROLE_LABELS: Record<UserRole, string> = {
	admin: 'Admin',
	user: 'User',
	viewer: 'Viewer',
	context_admin: 'Context Admin',
};

export const TOOL_CALL_DENSITIES = ['hidden', 'focused', 'compact', 'detailed'] as const;

/** How much detail to show for tool calls in the chat. */
export type ToolCallDensity = (typeof TOOL_CALL_DENSITIES)[number];

export const TOOL_CALL_DENSITY_LABELS: Record<ToolCallDensity, string> = {
	hidden: 'Show nothing',
	focused: 'Focused',
	compact: 'Compact',
	detailed: 'Detailed',
};

export const NOTIFICATION_CHANNELS = ['in_app', 'email', 'slack'] as const;
export type NotificationChannel = (typeof NOTIFICATION_CHANNELS)[number];

export const NOTIFICATION_CATEGORIES = [
	'budget',
	'feedback',
	'story_refresh',
	'seats',
	'shared',
	'subscription',
	'test_run',
	'story_health',
	'request',
] as const;
export type NotificationCategory = (typeof NOTIFICATION_CATEGORIES)[number];

export const NOTIFICATION_CATEGORY_LABELS: Record<NotificationCategory, string> = {
	budget: 'Budget alerts',
	feedback: 'Feedback alerts',
	story_refresh: 'Story refreshes',
	seats: 'Seats',
	shared: 'Shared with you',
	subscription: 'Subscriptions',
	test_run: 'Scheduled tests',
	story_health: 'Story monitoring',
	request: 'Requests',
};

export const NOTIFICATION_CATEGORY_DESCRIPTIONS: Record<NotificationCategory, string> = {
	budget: 'Alerts when a provider or member budget limit is reached.',
	feedback: 'Alerts when users leave positive or negative feedback.',
	story_refresh: 'Results of your story refreshes.',
	seats: 'When your scheduled work is paused or organization members lose their seat.',
	shared: 'When someone shares a story or chat with you.',
	subscription: "When you're added to a story's scheduled delivery.",
	test_run: 'When a scheduled run of the tests you scheduled fails.',
	story_health: 'When a story you edit goes over its daily cost limit or fails to deliver.',
	request: 'When someone asks you to approve sharing or review an answer, or the decision on a request you sent.',
};

export const NOTIFICATION_SETTING_KINDS = [
	{
		id: 'requests',
		label: 'Requests to review',
		description: 'Approvals waiting for you, and the outcome of requests you sent.',
		categories: ['request'],
		inboxLocked: true,
	},
	{
		id: 'problems',
		label: 'Problems with my stories and automations',
		description: 'Failed refreshes, deliveries, cost limits and other things you can fix.',
		categories: ['story_health'],
		inboxLocked: true,
	},
	{
		id: 'shared',
		label: 'Shared with me',
		description:
			'When someone shares a story or chat with you, makes you the owner, or changes who sees your story.',
		categories: ['shared'],
		inboxLocked: false,
	},
	{
		id: 'refreshes',
		label: 'Story refreshes and subscriptions',
		description: 'Refresh results and being added to a scheduled delivery.',
		categories: ['story_refresh', 'subscription'],
		inboxLocked: false,
	},
	{
		id: 'feedback',
		label: 'Feedback',
		description: 'When someone leaves feedback on a chat or a story.',
		categories: ['feedback'],
		inboxLocked: false,
	},
	{
		id: 'budgets',
		label: 'Budgets, seats and scheduled tests',
		description: 'Budget limits, seat changes and failed scheduled tests.',
		categories: ['budget', 'test_run', 'seats'],
		inboxLocked: false,
	},
] as const;

export type NotificationSettingKindId = (typeof NOTIFICATION_SETTING_KINDS)[number]['id'];

export const FEEDBACK_VOTES = ['up', 'down'] as const;
export type FeedbackVote = (typeof FEEDBACK_VOTES)[number];

export const FEEDBACK_SOURCES = ['chat', 'story'] as const;
export type FeedbackSource = (typeof FEEDBACK_SOURCES)[number];

/** Runs an automation whenever a matching thumbs up/down is left on a chat answer or a story. */
export type AutomationFeedbackTrigger = {
	enabled: boolean;
	votes: FeedbackVote[];
	sources: FeedbackSource[];
};

export const RUN_OUTCOMES = ['succeeded', 'failed'] as const;
export type RunOutcome = (typeof RUN_OUTCOMES)[number];

/** Runs an automation whenever a background run of nao ends with one of these outcomes. */
export type AutomationRunOutcomeTrigger = {
	enabled: boolean;
	outcomes: RunOutcome[];
};

export const NAO_EVENT_TYPES = ['feedback', 'test_run', 'recommendation_run'] as const;
export type NaoEventType = (typeof NAO_EVENT_TYPES)[number];
export type NaoRunEventType = Exclude<NaoEventType, 'feedback'>;

/** nao events an automation listens to, keyed by event type. */
export type AutomationEventTriggers = {
	feedback?: AutomationFeedbackTrigger;
	/** A scheduled test run ended. */
	test_run?: AutomationRunOutcomeTrigger;
	/** A context recommendations run ended. */
	recommendation_run?: AutomationRunOutcomeTrigger;
};

/** `enabled` is false once paused. An automation without a schedule also needs a webhook or nao event to run. */
export function isAutomationActive(automation: {
	cron: string;
	enabled: boolean;
	webhookEnabled: boolean;
	eventTriggers: AutomationEventTriggers;
}): boolean {
	if (!automation.enabled) {
		return false;
	}
	return (
		Boolean(automation.cron) ||
		automation.webhookEnabled ||
		NAO_EVENT_TYPES.some((eventType) => automation.eventTriggers[eventType]?.enabled)
	);
}

export type SharedItemLabel = 'story' | 'chat';

export type ShareSource = { type: 'chat'; shareId: string } | { type: 'story'; storyId: string };

export type FeedbackNotificationPayload = {
	kind: 'feedback';
	vote: 'up' | 'down';
	submitterName: string;
	chatTitle: string | null;
	storyId?: string;
	storyTitle?: string;
	explanation: string | null;
};

export type SharedNotificationPayload = {
	kind: 'shared';
	sharerName: string;
	itemLabel: SharedItemLabel;
	itemTitle: string;
	storyId?: string;
	visibility: Visibility;
	role?: ShareRole;
	isRoleChange?: boolean;
};

/** A broken story is one item that counts its failures in a row, and is resolved once it works again. */
export type StoryProblemProgress = {
	failures?: number;
	resolvedAt?: string;
	/** What the item said before its latest failure, newest first. */
	earlierFailures?: StoryProblemFailure[];
};

export type StoryProblemFailure = {
	failedAt: string;
	title: string;
	body: string | null;
};

export type StoryRefreshNotificationPayload = StoryProblemProgress & {
	kind: 'story_refresh';
	storyId: string;
	status: 'refreshed' | 'failed';
	queriesRefreshed?: number;
	trigger?: 'manual' | 'schedule';
	ownerName?: string;
	storyTitle?: string;
};

export type StorySubscriptionNotificationPayload = {
	kind: 'story_subscription';
	storyId: string;
	storyTitle: string;
	ownerName: string;
};

export type StoryHealthNotificationPayload = StoryProblemProgress & {
	kind: 'story_health';
	storyId: string;
	reason: 'cost' | 'delivery';
	/** The UTC day (`YYYY-MM-DD`) whose spend went over the limit, for cost alerts. */
	day?: string;
};

/** `storyId` and `storyTitle` are set when a single story was handed over. */
export type StoryTransferNotificationPayload = {
	kind: 'story_transfer';
	senderName: string;
	storyCount: number;
	storyId: string | null;
	storyTitle: string | null;
	previousOwnerName: string | null;
};

export type StorySharingChangeNotificationPayload = {
	kind: 'story_sharing_change';
	storyId: string;
	storyTitle: string;
	sharerName: string;
};

export const REVIEW_ROLES = ['approver', 'requester'] as const;
export const REVIEW_NOTE_MAX_LENGTH = 2000;
export type ReviewRole = (typeof REVIEW_ROLES)[number];

export type RowSecurityReviewNotificationPayload = {
	kind: 'row_security_review';
	storyId: string;
	storyTitle: string;
	requesterId: string;
	requesterName: string;
	ownerName: string;
	audienceLabel: string | null;
	status: 'pending' | 'approved' | 'declined';
	role: ReviewRole;
	decidedByName?: string;
	decidedById?: string;
	note?: string | null;
};

export const CHAT_REVIEW_VERDICTS = ['approved', 'needs_changes'] as const;
export const CHAT_REVIEW_STATUSES = ['pending', ...CHAT_REVIEW_VERDICTS] as const;
export type ChatReviewStatus = (typeof CHAT_REVIEW_STATUSES)[number];
export type ChatReviewVerdict = (typeof CHAT_REVIEW_VERDICTS)[number];

/** A chat owner asks the data team to check an answer before acting on it. */
export type ChatReviewNotificationPayload = {
	kind: 'chat_review';
	reviewId: string;
	chatId: string;
	messageId: string;
	chatTitle: string;
	requesterId: string;
	requesterName: string;
	requestNote: string | null;
	status: ChatReviewStatus;
	role: ReviewRole;
	decidedByName?: string;
	decidedById?: string;
	note?: string | null;
};

export type ReviewNotificationPayload = RowSecurityReviewNotificationPayload | ChatReviewNotificationPayload;

/** Problems with the user's own work, which always stay in the Inbox whatever the user mutes. */
export function isProblemNotification(notification: { category: NotificationCategory; payload?: unknown }): boolean {
	if (notification.category === 'story_health') {
		return true;
	}
	const { payload } = notification;
	return (
		notification.category === 'story_refresh' &&
		typeof payload === 'object' &&
		payload !== null &&
		'status' in payload &&
		payload.status === 'failed'
	);
}

/** Waits for the user until handled: a request they must review, or a problem they haven't read and still open. */
export function isWaitingNotification(notification: {
	category: NotificationCategory;
	payload?: unknown;
	readAt: Date | string | null;
}): boolean {
	return (
		isPendingApproverReview(notification.payload) ||
		(isProblemNotification(notification) && !notification.readAt && !isResolvedProblem(notification.payload))
	);
}

export function isResolvedProblem(payload: unknown): boolean {
	return typeof payload === 'object' && payload !== null && 'resolvedAt' in payload && Boolean(payload.resolvedAt);
}

export function isPendingApproverReview(payload: unknown): payload is ReviewNotificationPayload {
	return isReviewPayload(payload) && payload.role === 'approver' && payload.status === 'pending';
}

export function isReviewPayload(payload: unknown): payload is ReviewNotificationPayload {
	return isRowSecurityReviewPayload(payload) || isChatReviewPayload(payload);
}

export function isRowSecurityReviewPayload(payload: unknown): payload is RowSecurityReviewNotificationPayload {
	return hasPayloadKind(payload, 'row_security_review');
}

export function isChatReviewPayload(payload: unknown): payload is ChatReviewNotificationPayload {
	return hasPayloadKind(payload, 'chat_review');
}

function hasPayloadKind(payload: unknown, kind: string): boolean {
	return typeof payload === 'object' && payload !== null && 'kind' in payload && payload.kind === kind;
}

export const MAX_PRELOADED_SKILLS = 50;

/** Sandbox secrets are exposed to code as environment variables, so their names must be valid POSIX identifiers. */
export const SANDBOX_SECRET_NAME_PATTERN = /^[A-Z_][A-Z0-9_]*$/;
export const SANDBOX_SECRET_NAME_MAX_LENGTH = 64;
/** Anything shorter is not a secret, and would be masked from sandbox output far too eagerly. */
export const SANDBOX_SECRET_VALUE_MIN_LENGTH = 4;
export const SANDBOX_SECRET_VALUE_MAX_LENGTH = 8192;
export const SANDBOX_SECRET_DESCRIPTION_MAX_LENGTH = 200;

/** Environment variables the guest runtime relies on; a secret shadowing one would break the sandbox. */
export const SANDBOX_SECRET_RESERVED_NAMES = new Set([
	'PATH',
	'HOME',
	'USER',
	'SHELL',
	'PWD',
	'TERM',
	'LANG',
	'LC_ALL',
	'TMPDIR',
	'HOSTNAME',
	'LD_PRELOAD',
	'LD_LIBRARY_PATH',
	'PYTHONPATH',
	'PYTHONHOME',
	'PYTHONSTARTUP',
	'NODE_OPTIONS',
	'NODE_PATH',
]);

export function isReservedSandboxSecretName(name: string): boolean {
	return SANDBOX_SECRET_RESERVED_NAMES.has(name) || name.startsWith('LD_') || name.startsWith('LC_');
}

export const SEMANTIC_LAYER_MODES = ['exclusive', 'prioritized', 'disabled'] as const;

/**
 * How the agent routes metric questions when the project declares a semantic layer.
 * - `exclusive`: every question goes through the layer; raw SQL is not exposed at all.
 * - `prioritized` (default): try the layer first, fall back to SQL when it cannot answer.
 * - `disabled`: definitions stay readable as context, but the semantic tool is not exposed.
 */
export type SemanticLayerMode = (typeof SEMANTIC_LAYER_MODES)[number];

export const DEFAULT_SEMANTIC_LAYER_MODE: SemanticLayerMode = 'prioritized';

export const SIDEBAR_MODES = ['classic', 'tasks'] as const;
export type SidebarMode = (typeof SIDEBAR_MODES)[number];

export const CHAT_PANEL_SECTIONS = ['queries', 'charts', 'files', 'stories', 'contextWindow', 'budget'] as const;
export type ChatPanelSection = (typeof CHAT_PANEL_SECTIONS)[number];

export const DEFAULT_CHAT_PANEL_SECTIONS: ChatPanelSection[] = [...CHAT_PANEL_SECTIONS];

export interface UserPreferences {
	toolCallDensity?: ToolCallDensity;
	sidebarMode?: SidebarMode;
	chatPanelSections?: ChatPanelSection[];
}

export type UpdatedAtFilter = { mode: 'single'; value: string } | { mode: 'range'; start: string; end: string };

export const CHAT_REPLAY_TOOL_STATES = ['noToolsUsed', 'toolsNoErrors', 'toolsWithErrors'] as const;
export type ChatReplayToolState = (typeof CHAT_REPLAY_TOOL_STATES)[number];

export const CHAT_REPLAY_FEEDBACK_STATES = ['noVotes', 'upvotes', 'downvotes'] as const;
export type ChatReplayFeedbackState = (typeof CHAT_REPLAY_FEEDBACK_STATES)[number];

export const NO_CACHE_SCHEDULE = 'no-cache';

export const LLM_PROVIDERS = [
	'nao',
	'openai',
	'anthropic',
	'google',
	'mistral',
	'openrouter',
	'requesty',
	'ollama',
	'bedrock',
	'vertex',
	'azure',
	'databricks',
	'qwen',
	'minimax',
	'moonshot',
	'meta',
	'openaiCompatible',
] as const;

export const providerLabels: Record<LlmProviderKind, string> = {
	nao: 'nao',
	openai: 'OpenAI',
	anthropic: 'Anthropic',
	google: 'Google',
	mistral: 'Mistral',
	openrouter: 'OpenRouter',
	requesty: 'Requesty',
	ollama: 'Ollama',
	bedrock: 'Amazon Bedrock',
	vertex: 'Vertex AI',
	azure: 'Azure Foundry',
	databricks: 'Databricks',
	qwen: 'Qwen',
	minimax: 'MiniMax',
	moonshot: 'Moonshot',
	meta: 'Meta',
	openaiCompatible: 'OpenAI Compatible',
};

/** One of nao's built-in provider integrations. */
export type LlmProviderKind = (typeof LLM_PROVIDERS)[number];

/** The only kind a project can declare several times, each instance under a name of its own. */
export const NAMED_PROVIDER_KIND = 'openaiCompatible';
const NAMED_PROVIDER_SEPARATOR = '/';
const PROVIDER_NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;

/** An instance of the named kind, as an admin declared it, e.g. `openaiCompatible/my-vllm`. */
export type NamedLlmProvider = `${typeof NAMED_PROVIDER_KIND}/${string}`;

/**
 * How a project addresses a provider, and how every model, message and budget refers to it: either
 * a built-in kind, or a named instance of the kind that allows them.
 */
export type LlmProvider = LlmProviderKind | NamedLlmProvider;

/** The built-in integration backing a provider, which is the provider itself unless it is named. */
export function providerKind(provider: LlmProvider): LlmProviderKind {
	return provider.split(NAMED_PROVIDER_SEPARATOR)[0] as LlmProviderKind;
}

/** The name given to a provider instance, or null when the provider is a built-in kind. */
export function providerName(provider: LlmProvider): string | null {
	const separator = provider.indexOf(NAMED_PROVIDER_SEPARATOR);
	return separator === -1 ? null : provider.slice(separator + 1);
}

/** What to call a provider on screen: the name its admin gave it, or the name of its integration. */
export function providerLabel(provider: LlmProvider): string {
	return providerName(provider) ?? providerLabels[providerKind(provider)];
}

/** Turn what an admin typed into a provider name, or null when nothing usable is left of it. */
export function toProviderName(input: string): string | null {
	const name = input
		.trim()
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '');
	return PROVIDER_NAME_PATTERN.test(name) ? name : null;
}

export function toNamedProvider(name: string): LlmProvider {
	return `${NAMED_PROVIDER_KIND}${NAMED_PROVIDER_SEPARATOR}${name}`;
}

export function isLlmProvider(value: string): value is LlmProvider {
	const [kind, ...rest] = value.split(NAMED_PROVIDER_SEPARATOR);
	if (!(LLM_PROVIDERS as readonly string[]).includes(kind)) {
		return false;
	}
	if (rest.length === 0) {
		return true;
	}
	return kind === NAMED_PROVIDER_KIND && rest.length === 1 && PROVIDER_NAME_PATTERN.test(rest[0]);
}

export const LLM_ACCESS_MODES = ['project', 'user_group'] as const;
export type LlmAccessMode = (typeof LLM_ACCESS_MODES)[number];
export type LlmModelIdsByConfig = Record<string, string[]>;

export type LlmSelectedModel = {
	provider: LlmProvider;
	modelId: string;
	llmConfigId?: string;
};

export function isSameModel(model: LlmSelectedModel, other: LlmSelectedModel): boolean {
	return (
		model.provider === other.provider && model.modelId === other.modelId && model.llmConfigId === other.llmConfigId
	);
}

/** A selection saved before credentials were named has no `llmConfigId` and only matches a model a single credential serves. */
export function findSelectedModel<T extends LlmSelectedModel>(
	available: readonly T[],
	selection: LlmSelectedModel,
): T | undefined {
	const exact = available.find((model) => isSameModel(model, selection));
	if (exact || selection.llmConfigId) {
		return exact;
	}
	const sameModel = available.filter(
		(model) => model.provider === selection.provider && model.modelId === selection.modelId,
	);
	return sameModel.length === 1 ? sameModel[0] : undefined;
}

export type SummarySegment =
	| { type: 'text'; content: string }
	| {
			type: 'chart';
			chartType: string;
			title: string;
			kpiCount?: number;
			colors?: string[];
			queryId?: string;
			series?: {
				dataKey: string;
				label?: string;
				valueFormat?: ValueFormat;
			}[];
	  }
	| { type: 'table'; title: string }
	| { type: 'map'; mapType: string; title: string; color?: string }
	| { type: 'grid'; cols: number; widths: number[] | null; children: SummarySegment[] };

export type StorySummary = {
	segments: SummarySegment[];
};

export type FileTreeEntry = {
	name: string;
	path: string;
	type: 'file' | 'directory';
	children?: FileTreeEntry[];
	readOnly?: boolean;
};

export type ContextGitUnavailableReason =
	| 'github-unavailable'
	| 'git-unavailable'
	| 'repository-mismatch'
	| 'no-token'
	| 'no-repo'
	| 'unsupported-provider'
	| 'project-not-found'
	| 'project-ambiguous';

export type FileEditabilityReason =
	| ContextGitUnavailableReason
	| 'generated'
	| 'rendered-template'
	| 'synced-source'
	| 'not-tracked'
	| 'production-only'
	| 'branch-of-others';

export type FileEditabilityGuidance =
	| {
			message: string;
			actionKind: 'file' | 'route';
			actionPath: string;
			actionLabel: string;
	  }
	| {
			message: string;
			actionKind: null;
			actionPath: null;
			actionLabel: null;
	  };

export type FileContentResponse = {
	content: string;
	hash: string;
	isEditable: boolean;
	reason: FileEditabilityReason | null;
	guidance?: FileEditabilityGuidance;
};

export type FileWriteResponse = {
	hash: string;
};

export type FileContentSearchResult = {
	path: string;
	count: number;
	line: number;
	text: string;
};

export type FileContentSearchResponse = {
	results: FileContentSearchResult[];
	truncated: boolean;
};

export type ContextChangedFile = {
	path: string;
	kind: 'modified' | 'untracked' | 'deleted';
	additions: number | null;
	deletions: number | null;
};

/** A commit of the current branch, as listed among those not pushed yet. */
export type ContextCommit = {
	hash: string;
	subject: string;
	committedAt: string;
};

export type ContextBranchInfo = {
	currentBranch: string | null;
	defaultBranch: string;
	aheadCommitCount: number;
	unpushedCommitCount: number;
	/** The newest commits not pushed yet, at most 20, newest first; `unpushedCommitCount` counts them all. */
	unpushedCommits: ContextCommit[];
	branches: string[];
	suggestedBranch: string;
	/** False on a branch of another user, which the File Explorer only shows: commits go to a branch of one's own. */
	isCurrentBranchOwned: boolean;
};

/** A branch of a git repository, with who last committed to it when the git provider or git tells. */
export type RepoBranch = {
	name: string;
	commit: string;
	author: RepoBranchAuthor | null;
	committedAt: string | null;
	isMine: boolean;
};

export type RepoBranchAuthor = {
	name: string;
	/** The account on the git provider, when the commit email is linked to one. */
	login: string | null;
};

export type RepoBranchList = {
	branches: RepoBranch[];
	/** Whether `isMine` is known, which needs the user's own GitHub or GitLab account. */
	canFilterMine: boolean;
};

export type ContextBranchCreationResult = ContextBranchInfo & {
	usedFallbackBase: boolean;
};

export type ContextFileDiff = ContextChangedFile & {
	oldContent: string;
	newContent: string;
};

export const WARNING_BUDGET_THRESHOLD = 0.8;
export const MAX_BUDGET_LIMIT_USD = 200_000;

/** Multiples of the conversation cost warning at which a chat warns its user again. */
export const CONVERSATION_COST_TIER_FACTORS = [1, 2, 4] as const;
export type ConversationCostTier = 0 | 1 | 2 | 3;

export const BUDGET_PERIODS = ['day', 'week', 'month'] as const;
export type BudgetPeriod = (typeof BUDGET_PERIODS)[number];

export const MEMBER_BUDGET_PERIODS = ['week', 'month', 'year'] as const;
export type MemberBudgetPeriod = (typeof MEMBER_BUDGET_PERIODS)[number];

export type CalendarPeriod = BudgetPeriod | MemberBudgetPeriod;

export const SHARE_VISIBILITY = ['project', 'specific'] as const;
export type Visibility = (typeof SHARE_VISIBILITY)[number];

export const SHARE_ROLES = ['viewer', 'editor'] as const;
export type ShareRole = (typeof SHARE_ROLES)[number];

/** A story shared with its owner's row-level data rights shows viewers the owner's rows only once an admin approves it. */
export const ROW_SECURITY_BYPASS_STATUSES = ['pending', 'approved'] as const;
export type RowSecurityBypassStatus = (typeof ROW_SECURITY_BYPASS_STATUSES)[number];

export type StoryAccessRole = 'owner' | ShareRole;

export type StorySharingInfo = {
	visibility: Visibility;
	sharedWithCount: number;
	sharedWithGroupCount: number;
	isPinned: boolean;
};

export const FOLDER_VISIBILITY = ['private', 'public'] as const;
export type FolderVisibility = (typeof FOLDER_VISIBILITY)[number];

export const FOLDER_SYSTEM_TYPE = ['private_folder', 'shared_with_me'] as const;
export type FolderSystemType = (typeof FOLDER_SYSTEM_TYPE)[number];

export const STORY_ACTIONS = ['create', 'update', 'replace', 'publish'] as const;
export type StoryAction = (typeof STORY_ACTIONS)[number];

export const STORY_SOURCES = ['assistant', 'user'] as const;
export type StorySource = (typeof STORY_SOURCES)[number];

export const STORY_VERSION_ORIGINS = ['agent', 'editor', 'mcp', 'copy'] as const;
export type StoryVersionOrigin = (typeof STORY_VERSION_ORIGINS)[number];

export type StoryVersionVia = 'original_chat' | 'quick_question' | 'chat' | 'agent' | 'editor' | 'mcp' | 'copy';

export interface StoryVersionChange {
	author: { id: string; name: string } | null;
	via: StoryVersionVia;
	chat: { id: string; title: string } | null;
}

/** How a story was first made, told to the viewer without exposing someone else's chat. */
export type StoryOrigin =
	| { via: 'chat'; chatId: string; title: string; updatedAt: Date }
	| { via: 'deleted_chat' }
	| { via: 'member_chat'; ownerName: string }
	| { via: 'mcp' }
	| { via: 'copy' };

/** Where a story was first made, told without naming the chat it was made in. */
export type StoryCreationSource =
	| 'chat'
	| 'mcp'
	| 'slack'
	| 'teams'
	| 'whatsapp'
	| 'telegram'
	| 'mattermost'
	| 'discord'
	| 'automation'
	| 'copy';

export const STORY_FORMATS = ['classic', 'custom'] as const;
export type StoryFormat = (typeof STORY_FORMATS)[number];

export type ProjectChatReplayFacets<R extends string = string> = {
	userNames: string[];
	userNameCounts: Record<string, number>;
	userRoles: (R | 'Former member')[];
	userRoleCounts: Partial<Record<R | 'Former member', number>>;
	toolState: {
		noToolsUsed: number;
		toolsNoErrors: number;
		toolsWithErrors: number;
	};
};

export type ProjectChatListItem = {
	id: string;
	updatedAt: number;
	userId: string;
	userName: string;
	userRole: UserRole | null;
	title: string;
	source: string | null;
	numberOfMessages: number;
	totalTokens: number;
	cacheReadTokens: number;
	totalCost: number;
	feedbackText: string;
	downvotes: number;
	upvotes: number;
	toolErrorCount: number;
	toolAvailableCount: number;
	reviewStatus: ChatReviewStatus | null;
};

export type DownloadFormat = 'pdf' | 'html';
export const DOWNLOAD_FORMATS = ['pdf', 'html'] as const satisfies readonly DownloadFormat[];

/** Markdown is rebuilt from a story's code, so only markdown stories offer it: custom stories export a rendered snapshot. */
export type StoryDownloadFormat = DownloadFormat | 'markdown';
export const STORY_DOWNLOAD_FORMATS = [
	...DOWNLOAD_FORMATS,
	'markdown',
] as const satisfies readonly StoryDownloadFormat[];

export type ChatDownloadFormat = 'png' | 'csv' | 'xlsx' | 'other';
export const CHAT_DOWNLOAD_FORMATS = ['png', 'csv', 'xlsx', 'other'] as const satisfies readonly ChatDownloadFormat[];

/** A file taken out of permanent storage is recorded under its own extension. */
export type AnalyticsDownloadFormat = StoryDownloadFormat | ChatDownloadFormat | DocumentExtension;

export const ANALYTICS_EVENT_TYPES = [
	'page_view',
	'download',
	'fork',
	'favorite',
	'feedback',
	'refresh',
	'view_duration',
] as const;
export const ANALYTICS_ASSET_TYPES = ['chat', 'story'] as const;

export type AnalyticsEventType = (typeof ANALYTICS_EVENT_TYPES)[number];
export type AnalyticsAssetType = (typeof ANALYTICS_ASSET_TYPES)[number];

export type AnalyticsEventMetadata =
	| { type: 'page_view'; versionNumber?: number }
	| { type: 'download'; format: AnalyticsDownloadFormat; queryId?: string; versionNumber?: number; title?: string }
	| { type: 'fork'; resultId: string; scope: 'full' | 'selection'; versionNumber?: number }
	| { type: 'favorite'; favorited: boolean }
	| { type: 'feedback'; vote: 'up' | 'down'; explanation?: string }
	| { type: 'refresh'; trigger: 'manual' | 'scheduled'; queriesRefreshed?: number }
	| { type: 'view_duration'; durationMs: number; startedAt: number; versionNumber?: number };

export const MAX_CITATIONS_PER_MESSAGE = 100;
export const MAX_CITATION_TEXT_LENGTH = 10_000;

export interface CitationData {
	start: number;
	end: number;
	text: string;
	storySlug?: string;
	/** The chat the cited story belongs to, which can differ from the chat that quotes it. */
	storyChatId?: string;
	block?: StoryBlockReference;
	intent?: StoryCitationIntent;
}

export type StoryCitationIntent = 'ask' | 'edit';

/** Code cited from a story's source or a file of a custom story, whose path is the reference's title. */
export const CODE_CITATION_KIND = 'code';

export interface StoryBlockReference {
	kind: string;
	title?: string;
	queryId?: string;
	/** Position among the blocks sharing this kind, title and query, set only past the first. */
	occurrence?: number;
	lines?: StoryCodeLines;
	part?: StoryBlockPart;
}

export interface StoryCodeLines {
	start: number;
	end: number;
}

export type MessageBubble = { role: 'user' | 'assistant'; charCount: number };

export const CHAT_GROUP_BY_OPTIONS = ['star', 'date', 'project', 'ownership', 'sourcePlatform', 'none'] as const;
export const CHAT_FILTER_OPTIONS = ['all', 'mine', 'starred', 'shared', 'shared_with_me'] as const;

export type ChatGroupBy = (typeof CHAT_GROUP_BY_OPTIONS)[number];
export type ChatFilterType = (typeof CHAT_FILTER_OPTIONS)[number];

export interface GroupedChatItem {
	id: string;
	projectId: string;
	title: string;
	isStarred: boolean;
	isOnboarding: boolean;
	createdAt: number;
	updatedAt: number;
	kind: 'own' | 'shared';
	shareId?: string;
	ownerName: string;
	/** Status of the chat's latest data team review, on the owner's own chats. */
	reviewStatus?: ChatReviewStatus | null;
}

export interface ChatGroup {
	label: string | null;
	chats: GroupedChatItem[];
}

export interface GroupedChatListResponse {
	groups: ChatGroup[];
}

export const CHAT_TASK_STATUSES = ['working', 'waiting', 'draft', 'snoozed', 'settled'] as const;
export type ChatTaskStatus = (typeof CHAT_TASK_STATUSES)[number];

export const CHAT_TASK_ACTIONS = ['settle', 'snooze', 'wake'] as const;
export type ChatTaskAction = (typeof CHAT_TASK_ACTIONS)[number];

/** A chat seen as a task: an own chat, a chat shared with the user or an automation run. */
export interface ChatTask {
	chatId: string;
	title: string;
	source: 'chat' | 'shared' | 'automation';
	/** The server never knows about unsent drafts, the sidebar adds them. */
	status: Exclude<ChatTaskStatus, 'draft'>;
	/** Why the task needs attention or where it comes from, such as a failed run or who shared it. */
	detail: string | null;
	activityAt: number;
	snoozedUntil: number | null;
	shareId?: string;
	isOnboarding: boolean;
}

export const MCP_EMBED_KINDS = ['story', 'chart', 'map'] as const satisfies readonly string[];

export type McpEmbedKind = (typeof MCP_EMBED_KINDS)[number];

export type EmbedTokenPayload = {
	type: McpEmbedKind;
	resourceId: string;
	projectId: string;
	viewerId?: string;
	exp: number;
};

export type StoryPanelDisplayMode = 'grid' | 'lines';

export const RECIPIENT_MODES = ['all', 'specific'] as const;
export type RecipientMode = (typeof RECIPIENT_MODES)[number];

export const REPO_PROVIDERS = ['github', 'gitlab'] as const;
export const BULK_ITEMS_LIMIT = 100;

export type RepoProvider = (typeof REPO_PROVIDERS)[number];
export type BulkStoryItem = { kind: 'own'; storyId: string } | { kind: 'shared-project'; storyId: string };
