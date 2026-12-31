import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s, { DBProject } from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { MESSAGING_SECRET_FIELDS, SlackReplyMode, SlackTransportMode } from '../types/messaging-provider';
import { EMPTY_SECRET, sealFields } from '../utils/secret-vault';
import {
	listOpenedProjectSettings,
	openProjectSettings,
	toLlmSelectedModel,
	updateProjectSettings,
} from './project-settings.queries';

export const getProjectSlackConfig = async (projectId: string): Promise<SlackConfig | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.id, projectId)).execute();
	const settings = project ? await openProjectSettings(project, 'slackSettings') : null;

	if (!settings?.slackBotToken) {
		return null;
	}

	const transportMode: SlackTransportMode = settings.slackTransportMode === 'socket' ? 'socket' : 'webhook';

	if (transportMode === 'webhook' && !settings.slackSigningSecret) {
		return null;
	}
	if (transportMode === 'socket' && !settings.slackAppToken) {
		return null;
	}

	return {
		projectId,
		botToken: settings.slackBotToken,
		signingSecret: settings.slackSigningSecret ?? '',
		redirectUrl: env.BETTER_AUTH_URL || 'http://localhost:3000/',
		modelSelection: toLlmSelectedModel(
			settings.slackllmProvider,
			settings.slackllmModelId,
			settings.slackllmConfigId,
		),
		autoCreateUsersEnabled: settings.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: settings.autoCreateUsersDomains ?? [],
		transportMode,
		appToken: settings.slackAppToken ?? '',
		replyMode: toSlackReplyMode(settings.slackReplyMode),
		dmScopeMissing: settings.slackDmScopeMissing ?? false,
		dmThreadsEnabled: settings.slackDmThreadsEnabled ?? false,
	};
};

export const upsertProjectSlackConfig = async (data: {
	projectId: string;
	botToken: string;
	signingSecret: string;
	transportMode: SlackTransportMode;
	appToken?: string;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
}): Promise<{
	botToken: string;
	signingSecret: string;
	transportMode: SlackTransportMode;
	appToken: string;
	modelSelection?: LlmSelectedModel;
	replyMode: SlackReplyMode;
}> => {
	const secrets = await sealSlackSecrets(data);
	const updated = await updateProjectSettings(data.projectId, 'slackSettings', (existing) => ({
		...secrets,
		slackllmProvider: data.modelProvider ?? '',
		slackllmModelId: data.modelId ?? '',
		slackllmConfigId: data.llmConfigId,
		autoCreateUsersEnabled: existing?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: existing?.autoCreateUsersDomains ?? [],
		slackTransportMode: data.transportMode,
		slackReplyMode: toSlackReplyMode(existing?.slackReplyMode),
		slackDmThreadsEnabled: existing?.slackDmThreadsEnabled,
	}));

	const settings = await openProjectSettings(updated, 'slackSettings');
	return {
		botToken: settings?.slackBotToken || '',
		signingSecret: settings?.slackSigningSecret || '',
		transportMode: settings?.slackTransportMode === 'socket' ? 'socket' : 'webhook',
		appToken: settings?.slackAppToken || '',
		modelSelection: toLlmSelectedModel(
			settings?.slackllmProvider,
			settings?.slackllmModelId,
			settings?.slackllmConfigId,
		),
		replyMode: toSlackReplyMode(settings?.slackReplyMode),
	};
};

/** Overwrite only the credential and transport fields, keeping the UI-managed ones. */
export const applySlackTransportSettings = async (data: {
	projectId: string;
	botToken: string;
	signingSecret: string;
	transportMode: SlackTransportMode;
	appToken: string;
}): Promise<void> => {
	const secrets = await sealSlackSecrets(data);
	await updateProjectSettings(data.projectId, 'slackSettings', (existing) => ({
		...secrets,
		slackTransportMode: data.transportMode,
		slackSettingsSource: 'env',
		slackllmProvider: existing?.slackllmProvider ?? '',
		slackllmModelId: existing?.slackllmModelId ?? '',
		slackllmConfigId: existing?.slackllmConfigId,
		autoCreateUsersEnabled: existing?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: existing?.autoCreateUsersDomains ?? [],
		slackReplyMode: toSlackReplyMode(existing?.slackReplyMode),
		slackDmThreadsEnabled: existing?.slackDmThreadsEnabled,
	}));
};

export const updateProjectSlackModel = async (
	projectId: string,
	modelProvider: LlmProvider | null,
	modelId: string | null,
	llmConfigId: string | null,
): Promise<void> => {
	await updateProjectSettings(projectId, 'slackSettings', (existing) => ({
		slackBotToken: existing?.slackBotToken ?? EMPTY_SECRET,
		slackSigningSecret: existing?.slackSigningSecret ?? EMPTY_SECRET,
		slackllmProvider: modelProvider ?? '',
		slackllmModelId: modelId ?? '',
		slackllmConfigId: llmConfigId ?? undefined,
		autoCreateUsersEnabled: existing?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: existing?.autoCreateUsersDomains ?? [],
		slackTransportMode: existing?.slackTransportMode ?? 'webhook',
		slackAppToken: existing?.slackAppToken ?? EMPTY_SECRET,
		slackReplyMode: toSlackReplyMode(existing?.slackReplyMode),
		slackDmThreadsEnabled: existing?.slackDmThreadsEnabled,
		// A model change edits a UI-managed field; credential ownership is untouched.
		slackSettingsSource: existing?.slackSettingsSource,
	}));
};

export const updateProjectSlackReplyMode = async (projectId: string, replyMode: SlackReplyMode): Promise<void> => {
	await updateProjectSettings(projectId, 'slackSettings', (existing) => {
		if (!existing) {
			throw new Error(`Slack is not configured for project ${projectId}`);
		}
		return { ...existing, slackReplyMode: replyMode };
	});
};

export const updateProjectSlackDmThreads = async (projectId: string, enabled: boolean): Promise<void> => {
	await updateProjectSettings(projectId, 'slackSettings', (existing) => {
		if (!existing) {
			throw new Error(`Slack is not configured for project ${projectId}`);
		}
		return { ...existing, slackDmThreadsEnabled: enabled };
	});
};

export const updateProjectSlackAutoCreateUsers = async (
	projectId: string,
	enabled: boolean,
	domains: string[],
): Promise<void> => {
	await updateProjectSettings(projectId, 'slackSettings', (existing) => {
		if (!existing) {
			throw new Error(`Slack is not configured for project ${projectId}`);
		}
		return { ...existing, autoCreateUsersEnabled: enabled, autoCreateUsersDomains: domains };
	});
};

export const setSlackDmScopeMissing = async (projectId: string, missing: boolean): Promise<void> => {
	await updateProjectSettings(projectId, 'slackSettings', (existing) =>
		existing ? { ...existing, slackDmScopeMissing: missing } : undefined,
	);
};

export const deleteProjectSlackConfig = async (projectId: string): Promise<void> => {
	await db.update(s.project).set({ slackSettings: null }).where(eq(s.project.id, projectId)).execute();
};

export interface SlackConfig {
	projectId: string;
	botToken: string;
	signingSecret: string;
	redirectUrl: string;
	modelSelection?: LlmSelectedModel;
	autoCreateUsersEnabled: boolean;
	autoCreateUsersDomains: string[];
	transportMode: SlackTransportMode;
	appToken: string;
	replyMode: SlackReplyMode;
	dmScopeMissing: boolean;
	/** Drives the Slack adapter's `agentView`, which makes every top-level DM message its own thread. */
	dmThreadsEnabled: boolean;
}

export const listSocketModeSlackConfigs = async (): Promise<SlackConfig[]> => {
	const projects = await listOpenedProjectSettings('slackSettings');
	const configs: SlackConfig[] = [];
	for (const { projectId, settings } of projects) {
		if (!settings.slackBotToken || settings.slackTransportMode !== 'socket' || !settings.slackAppToken) {
			continue;
		}
		configs.push({
			projectId,
			botToken: settings.slackBotToken,
			signingSecret: settings.slackSigningSecret ?? '',
			redirectUrl: env.BETTER_AUTH_URL || 'http://localhost:3000/',
			modelSelection: toLlmSelectedModel(
				settings.slackllmProvider,
				settings.slackllmModelId,
				settings.slackllmConfigId,
			),
			autoCreateUsersEnabled: settings.autoCreateUsersEnabled ?? false,
			autoCreateUsersDomains: settings.autoCreateUsersDomains ?? [],
			transportMode: 'socket',
			appToken: settings.slackAppToken,
			replyMode: toSlackReplyMode(settings.slackReplyMode),
			dmScopeMissing: settings.slackDmScopeMissing ?? false,
			dmThreadsEnabled: settings.slackDmThreadsEnabled ?? false,
		});
	}
	return configs;
};

function sealSlackSecrets(data: { projectId: string; botToken: string; signingSecret: string; appToken?: string }) {
	return sealFields(
		{ projectId: data.projectId },
		{
			slackBotToken: data.botToken,
			slackSigningSecret: data.signingSecret,
			slackAppToken: data.appToken ?? '',
		},
		MESSAGING_SECRET_FIELDS.slackSettings,
	);
}

function toSlackReplyMode(replyMode: string | null | undefined): SlackReplyMode {
	return replyMode === 'mention' ? 'mention' : 'thread';
}

// Re-export DBProject for backward compatibility where needed
export type { DBProject };
