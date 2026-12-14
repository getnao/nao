import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s, { DBProject } from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { SlackReplyMode, SlackTransportMode } from '../types/messaging-provider';
import { toLlmSelectedModel, updateProjectSettings } from './project-settings.queries';
import * as SlackInstallationQueries from './project-slack-installation.queries';

export const getProjectSlackConfig = async (projectId: string): Promise<SlackConfig | null> => {
	const [project, installation] = await Promise.all([
		db
			.select()
			.from(s.project)
			.where(eq(s.project.id, projectId))
			.then(([result]) => result),
		SlackInstallationQueries.getSlackInstallationByProjectId(projectId),
	]);

	if (!project) {
		return null;
	}

	const settings = project?.slackSettings;
	const isOAuth = Boolean(installation);
	const hasManualConfig = Boolean(
		settings?.slackBotToken &&
		(settings.slackTransportMode === 'socket' ? settings.slackAppToken : settings.slackSigningSecret),
	);
	const botToken = installation?.encryptedBotToken ?? settings?.slackBotToken;
	const signingSecret = isOAuth ? env.CLOUD_SLACK_OAUTH_SIGNING_SECRET : settings?.slackSigningSecret;

	if (!botToken) {
		return null;
	}

	const transportMode: SlackTransportMode = isOAuth
		? 'webhook'
		: settings?.slackTransportMode === 'socket'
			? 'socket'
			: 'webhook';

	if (transportMode === 'webhook' && !signingSecret) {
		return null;
	}

	if (transportMode === 'socket' && !settings?.slackAppToken) {
		return null;
	}

	return {
		projectId,
		isOAuth,
		hasManualConfig,
		botToken,
		signingSecret: signingSecret ?? '',
		redirectUrl: env.BETTER_AUTH_URL,
		modelSelection: toLlmSelectedModel(
			settings?.slackllmProvider,
			settings?.slackllmModelId,
			settings?.slackllmConfigId,
		),
		autoCreateUsersEnabled: settings?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: settings?.autoCreateUsersDomains ?? [],
		transportMode,
		appToken: isOAuth ? '' : (settings?.slackAppToken ?? ''),
		replyMode: toSlackReplyMode(settings?.slackReplyMode),
		dmScopeMissing: settings?.slackDmScopeMissing ?? false,
		dmThreadsEnabled: settings?.slackDmThreadsEnabled ?? false,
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
	const updated = await updateProjectSettings(data.projectId, 'slackSettings', (existing) => ({
		slackBotToken: data.botToken,
		slackSigningSecret: data.signingSecret,
		slackllmProvider: data.modelProvider ?? '',
		slackllmModelId: data.modelId ?? '',
		slackllmConfigId: data.llmConfigId,
		autoCreateUsersEnabled: existing?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: existing?.autoCreateUsersDomains ?? [],
		slackTransportMode: data.transportMode,
		slackAppToken: data.appToken ?? '',
		slackReplyMode: toSlackReplyMode(existing?.slackReplyMode),
		slackDmThreadsEnabled: existing?.slackDmThreadsEnabled,
	}));

	const settings = updated.slackSettings;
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

export const ensureProjectSlackSettings = async (projectId: string): Promise<void> => {
	await updateProjectSettings(
		projectId,
		'slackSettings',
		(existing) =>
			existing ?? {
				slackBotToken: '',
				slackSigningSecret: '',
				slackllmProvider: '',
				slackllmModelId: '',
				autoCreateUsersEnabled: false,
				autoCreateUsersDomains: [],
				slackTransportMode: 'webhook',
				slackAppToken: '',
				slackReplyMode: 'thread',
				slackDmThreadsEnabled: false,
			},
	);
};

/** Overwrite only the credential and transport fields, keeping the UI-managed ones. */
export const applySlackTransportSettings = async (data: {
	projectId: string;
	botToken: string;
	signingSecret: string;
	transportMode: SlackTransportMode;
	appToken: string;
}): Promise<void> => {
	await updateProjectSettings(data.projectId, 'slackSettings', (existing) => ({
		slackBotToken: data.botToken,
		slackSigningSecret: data.signingSecret,
		slackTransportMode: data.transportMode,
		slackAppToken: data.appToken,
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
		slackBotToken: existing?.slackBotToken ?? '',
		slackSigningSecret: existing?.slackSigningSecret ?? '',
		slackllmProvider: modelProvider ?? '',
		slackllmModelId: modelId ?? '',
		slackllmConfigId: llmConfigId ?? undefined,
		autoCreateUsersEnabled: existing?.autoCreateUsersEnabled ?? false,
		autoCreateUsersDomains: existing?.autoCreateUsersDomains ?? [],
		slackTransportMode: existing?.slackTransportMode ?? 'webhook',
		slackAppToken: existing?.slackAppToken ?? '',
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
	isOAuth: boolean;
	hasManualConfig: boolean;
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
	const projects = await db.select().from(s.project).execute();
	const configs: SlackConfig[] = [];
	for (const project of projects) {
		const settings = project.slackSettings;
		if (!settings?.slackBotToken || settings.slackTransportMode !== 'socket' || !settings.slackAppToken) {
			continue;
		}
		configs.push({
			projectId: project.id,
			isOAuth: false,
			hasManualConfig: true,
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

function toSlackReplyMode(replyMode: string | null | undefined): SlackReplyMode {
	return replyMode === 'mention' ? 'mention' : 'thread';
}

// Re-export DBProject for backward compatibility where needed
export type { DBProject };
