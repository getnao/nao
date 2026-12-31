import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { takeFirstOrThrow } from '../utils/queries';
import { EMPTY_SECRET, sealSecret } from '../utils/secret-vault';
import { openProjectSettings, toLlmSelectedModel, updateProjectSettings } from './project-settings.queries';

export const getProjectTelegramConfig = async (projectId: string): Promise<TelegramConfig | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.id, projectId)).execute();
	const settings = project ? await openProjectSettings(project, 'telegramSettings') : null;

	if (!settings?.telegramBotToken) {
		return null;
	}

	return {
		projectId,
		botToken: settings.telegramBotToken,
		redirectUrl: env.BETTER_AUTH_URL || 'http://localhost:3000/',
		modelSelection: toLlmSelectedModel(
			settings.telegramLlmProvider,
			settings.telegramLlmModelId,
			settings.telegramLlmConfigId,
		),
	};
};

export const upsertProjectTelegramConfig = async (data: {
	projectId: string;
	botToken: string;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
}): Promise<{
	botToken: string;
	modelSelection?: LlmSelectedModel;
}> => {
	const updated = await takeFirstOrThrow(
		db
			.update(s.project)
			.set({
				telegramSettings: {
					telegramBotToken: await sealSecret({ projectId: data.projectId }, data.botToken),
					telegramLlmProvider: data.modelProvider ?? '',
					telegramLlmModelId: data.modelId ?? '',
					telegramLlmConfigId: data.llmConfigId,
				},
			})
			.where(eq(s.project.id, data.projectId))
			.returning()
			.execute(),
		`Project not found: ${data.projectId}`,
	);

	const settings = await openProjectSettings(updated, 'telegramSettings');
	return {
		botToken: settings?.telegramBotToken || '',
		modelSelection: toLlmSelectedModel(
			settings?.telegramLlmProvider,
			settings?.telegramLlmModelId,
			settings?.telegramLlmConfigId,
		),
	};
};

export const updateProjectTelegramModel = async (
	projectId: string,
	modelProvider: LlmProvider | null,
	modelId: string | null,
	llmConfigId: string | null,
): Promise<void> => {
	await updateProjectSettings(projectId, 'telegramSettings', (existing) => ({
		telegramBotToken: existing?.telegramBotToken ?? EMPTY_SECRET,
		telegramLlmProvider: modelProvider ?? '',
		telegramLlmModelId: modelId ?? '',
		telegramLlmConfigId: llmConfigId ?? undefined,
	}));
};

export const deleteProjectTelegramConfig = async (projectId: string): Promise<void> => {
	await db.update(s.project).set({ telegramSettings: null }).where(eq(s.project.id, projectId)).execute();
};

export interface TelegramConfig {
	projectId: string;
	botToken: string;
	redirectUrl: string;
	modelSelection?: LlmSelectedModel;
}
