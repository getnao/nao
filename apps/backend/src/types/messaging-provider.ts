import { CardChild, Message, SentMessage, Thread } from 'chat';

import { User } from '../db/abstractSchema';
import type { WithStoredSecrets } from './stored-secret';

export type ConversationContext = {
	thread: Thread;
	userMessage: Message;
	user: User | null;
	chatId: string;
	convMessage: SentMessage | null;
	blocks: CardChild[];
	textBlockIndex: number;
	textBlockCount: number;
	isNewChat: boolean;
	modelId: string | undefined;
	timezone: string | undefined;
};

export type SqlOutput = {
	name: string | null;
	rows: Record<string, unknown>[];
};

export type ToolCallEntry = {
	type: string;
	input: Record<string, string>;
	toolCallId: string;
};

export type StreamState = {
	renderedToolCallIds: Set<string>;
	sqlOutputs: Map<string, SqlOutput>;
	lastUpdateAt: number;
	toolGroup: Map<string, ToolCallEntry>;
	toolGroupBlockIndex: number;
};

export type Provider = 'slack' | 'teams' | 'telegram' | 'mattermost' | 'discord' | 'whatsapp' | 'automation';

export const SLACK_TRANSPORT_MODES = ['webhook', 'socket'] as const;
export type SlackTransportMode = (typeof SLACK_TRANSPORT_MODES)[number];

export const SLACK_REPLY_MODES = ['thread', 'mention'] as const;
export type SlackReplyMode = (typeof SLACK_REPLY_MODES)[number];

export type SlackSettings = {
	slackBotToken: string;
	slackSigningSecret: string;
	slackllmProvider: string;
	slackllmModelId: string;
	slackllmConfigId?: string;
	autoCreateUsersEnabled?: boolean;
	autoCreateUsersDomains?: string[];
	slackTransportMode?: SlackTransportMode;
	slackAppToken?: string;
	slackReplyMode?: SlackReplyMode;
	slackDmThreadsEnabled?: boolean;
	// Who last wrote the credential/transport fields: 'env' after the boot-time
	// SLACK_* seed, absent after a Settings > Slack credentials save (which hands
	// ownership to the UI so the seed stops overwriting). Edits to UI-managed
	// fields (model, reply mode, auto-create users) leave ownership untouched.
	slackSettingsSource?: 'env';
	slackDmScopeMissing?: boolean;
};

export type TeamsSettings = {
	teamsAppId: string;
	teamsAppPassword: string;
	teamsTenantId: string;
	teamsLlmProvider: string;
	teamsLlmModelId: string;
	teamsLlmConfigId?: string;
};

export type TelegramSettings = {
	telegramBotToken: string;
	telegramLlmProvider: string;
	telegramLlmModelId: string;
	telegramLlmConfigId?: string;
};

export type MattermostSettings = {
	mattermostBaseUrl: string;
	mattermostBotToken: string;
	mattermostLlmProvider: string;
	mattermostLlmModelId: string;
	mattermostLlmConfigId?: string;
	mattermostInteractiveButtonsEnabled?: boolean;
	mattermostCallbackUrl?: string;
};

export type DiscordSettings = {
	discordBotToken: string;
	discordApplicationId: string;
	discordPublicKey: string;
	discordLlmProvider: string;
	discordLlmModelId: string;
	discordLlmConfigId?: string;
	discordMentionRoleIds?: string[];
	discordRespondToChannelIds?: string[];
	discordFallbackUserId?: string;
	discordFallbackUserEmail?: string;
	discordHideAnswerLink?: boolean;
};

export type WhatsappSettings = {
	whatsappAccessToken: string;
	whatsappAppSecret: string;
	whatsappPhoneNumberId: string;
	whatsappVerifyToken: string;
	whatsappLlmProvider: string;
	whatsappLlmModelId: string;
	whatsappLlmConfigId?: string;
};

export interface MessagingSettings {
	slackSettings: SlackSettings;
	teamsSettings: TeamsSettings;
	telegramSettings: TelegramSettings;
	mattermostSettings: MattermostSettings;
	discordSettings: DiscordSettings;
	whatsappSettings: WhatsappSettings;
}

/** The provider settings blobs on `project` that hold more than one writer-editable field. */
export type ProjectMessagingSettingsKey = keyof MessagingSettings;

/** The fields of each settings blob that are encrypted in the database. */
export const MESSAGING_SECRET_FIELDS = {
	slackSettings: ['slackBotToken', 'slackSigningSecret', 'slackAppToken'],
	teamsSettings: ['teamsAppPassword'],
	telegramSettings: ['telegramBotToken'],
	mattermostSettings: ['mattermostBotToken'],
	discordSettings: ['discordBotToken'],
	whatsappSettings: ['whatsappAccessToken', 'whatsappAppSecret', 'whatsappVerifyToken'],
} as const;

export type StoredSlackSettings = WithStoredSecrets<
	SlackSettings,
	(typeof MESSAGING_SECRET_FIELDS.slackSettings)[number]
>;
export type StoredTeamsSettings = WithStoredSecrets<
	TeamsSettings,
	(typeof MESSAGING_SECRET_FIELDS.teamsSettings)[number]
>;
export type StoredTelegramSettings = WithStoredSecrets<
	TelegramSettings,
	(typeof MESSAGING_SECRET_FIELDS.telegramSettings)[number]
>;
export type StoredMattermostSettings = WithStoredSecrets<
	MattermostSettings,
	(typeof MESSAGING_SECRET_FIELDS.mattermostSettings)[number]
>;
export type StoredDiscordSettings = WithStoredSecrets<
	DiscordSettings,
	(typeof MESSAGING_SECRET_FIELDS.discordSettings)[number]
>;
export type StoredWhatsappSettings = WithStoredSecrets<
	WhatsappSettings,
	(typeof MESSAGING_SECRET_FIELDS.whatsappSettings)[number]
>;
