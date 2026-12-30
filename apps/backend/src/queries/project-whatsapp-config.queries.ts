import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { takeFirstOrThrow } from '../utils/queries';
import { EMPTY_SECRET, sealSecret } from '../utils/secret-vault';
import { openProjectSettings, toLlmSelectedModel, updateProjectSettings } from './project-settings.queries';

export const getProjectWhatsappConfig = async (projectId: string): Promise<WhatsappConfig | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.id, projectId)).execute();
	const settings = project ? await openProjectSettings(project, 'whatsappSettings') : null;

	if (
		!settings?.whatsappAccessToken ||
		!settings?.whatsappAppSecret ||
		!settings?.whatsappPhoneNumberId ||
		!settings?.whatsappVerifyToken
	) {
		return null;
	}

	return {
		projectId,
		accessToken: settings.whatsappAccessToken,
		appSecret: settings.whatsappAppSecret,
		phoneNumberId: settings.whatsappPhoneNumberId,
		verifyToken: settings.whatsappVerifyToken,
		redirectUrl: env.BETTER_AUTH_URL || 'http://localhost:3000/',
		modelSelection: toLlmSelectedModel(
			settings.whatsappLlmProvider,
			settings.whatsappLlmModelId,
			settings.whatsappLlmConfigId,
		),
	};
};

export const upsertProjectWhatsappConfig = async (data: {
	projectId: string;
	accessToken: string;
	appSecret: string;
	phoneNumberId: string;
	verifyToken: string;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
}): Promise<{
	accessToken: string;
	appSecret: string;
	phoneNumberId: string;
	verifyToken: string;
	modelSelection?: LlmSelectedModel;
}> => {
	const updated = await takeFirstOrThrow(
		db
			.update(s.project)
			.set({
				whatsappSettings: {
					whatsappAccessToken: await sealSecret({ projectId: data.projectId }, data.accessToken),
					whatsappAppSecret: await sealSecret({ projectId: data.projectId }, data.appSecret),
					whatsappPhoneNumberId: data.phoneNumberId,
					whatsappVerifyToken: await sealSecret({ projectId: data.projectId }, data.verifyToken),
					whatsappLlmProvider: data.modelProvider ?? '',
					whatsappLlmModelId: data.modelId ?? '',
					whatsappLlmConfigId: data.llmConfigId,
				},
			})
			.where(eq(s.project.id, data.projectId))
			.returning()
			.execute(),
		`Project not found: ${data.projectId}`,
	);

	const settings = await openProjectSettings(updated, 'whatsappSettings');
	return {
		accessToken: settings?.whatsappAccessToken || '',
		appSecret: settings?.whatsappAppSecret || '',
		phoneNumberId: settings?.whatsappPhoneNumberId || '',
		verifyToken: settings?.whatsappVerifyToken || '',
		modelSelection: toLlmSelectedModel(
			settings?.whatsappLlmProvider,
			settings?.whatsappLlmModelId,
			settings?.whatsappLlmConfigId,
		),
	};
};

export const updateProjectWhatsappModel = async (
	projectId: string,
	modelProvider: LlmProvider | null,
	modelId: string | null,
	llmConfigId: string | null,
): Promise<void> => {
	await updateProjectSettings(projectId, 'whatsappSettings', (existing) => ({
		whatsappAccessToken: existing?.whatsappAccessToken ?? EMPTY_SECRET,
		whatsappAppSecret: existing?.whatsappAppSecret ?? EMPTY_SECRET,
		whatsappPhoneNumberId: existing?.whatsappPhoneNumberId ?? '',
		whatsappVerifyToken: existing?.whatsappVerifyToken ?? EMPTY_SECRET,
		whatsappLlmProvider: modelProvider ?? '',
		whatsappLlmModelId: modelId ?? '',
		whatsappLlmConfigId: llmConfigId ?? undefined,
	}));
};

export const deleteProjectWhatsappConfig = async (projectId: string): Promise<void> => {
	await db.update(s.project).set({ whatsappSettings: null }).where(eq(s.project.id, projectId)).execute();
};

export interface WhatsappConfig {
	projectId: string;
	accessToken: string;
	appSecret: string;
	phoneNumberId: string;
	verifyToken: string;
	redirectUrl: string;
	modelSelection?: LlmSelectedModel;
}
