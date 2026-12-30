import type { LlmProvider, LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { env } from '../env';
import { takeFirstOrThrow } from '../utils/queries';
import { EMPTY_SECRET, sealSecret } from '../utils/secret-vault';
import { openProjectSettings, toLlmSelectedModel, updateProjectSettings } from './project-settings.queries';

export const getProjectTeamsConfig = async (projectId: string): Promise<TeamsConfig | null> => {
	const [project] = await db.select().from(s.project).where(eq(s.project.id, projectId)).execute();
	const settings = project ? await openProjectSettings(project, 'teamsSettings') : null;

	if (!settings?.teamsAppId || !settings?.teamsAppPassword || !settings?.teamsTenantId) {
		return null;
	}

	return {
		projectId,
		appId: settings.teamsAppId,
		appPassword: settings.teamsAppPassword,
		tenantId: settings.teamsTenantId,
		redirectUrl: env.BETTER_AUTH_URL || 'http://localhost:3000/',
		modelSelection: toLlmSelectedModel(
			settings.teamsLlmProvider,
			settings.teamsLlmModelId,
			settings.teamsLlmConfigId,
		),
	};
};

export const upsertProjectTeamsConfig = async (data: {
	projectId: string;
	appId: string;
	appPassword: string;
	tenantId: string;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
}): Promise<{
	appId: string;
	appPassword: string;
	tenantId: string;
	modelSelection?: LlmSelectedModel;
}> => {
	const updated = await takeFirstOrThrow(
		db
			.update(s.project)
			.set({
				teamsSettings: {
					teamsAppId: data.appId,
					teamsAppPassword: await sealSecret({ projectId: data.projectId }, data.appPassword),
					teamsTenantId: data.tenantId,
					teamsLlmProvider: data.modelProvider ?? '',
					teamsLlmModelId: data.modelId ?? '',
					teamsLlmConfigId: data.llmConfigId,
				},
			})
			.where(eq(s.project.id, data.projectId))
			.returning()
			.execute(),
		`Project not found: ${data.projectId}`,
	);

	const settings = await openProjectSettings(updated, 'teamsSettings');
	return {
		appId: settings?.teamsAppId || '',
		appPassword: settings?.teamsAppPassword || '',
		tenantId: settings?.teamsTenantId || '',
		modelSelection: toLlmSelectedModel(
			settings?.teamsLlmProvider,
			settings?.teamsLlmModelId,
			settings?.teamsLlmConfigId,
		),
	};
};

export const updateProjectTeamsModel = async (
	projectId: string,
	modelProvider: LlmProvider | null,
	modelId: string | null,
	llmConfigId: string | null,
): Promise<void> => {
	await updateProjectSettings(projectId, 'teamsSettings', (existing) => ({
		teamsAppId: existing?.teamsAppId ?? '',
		teamsAppPassword: existing?.teamsAppPassword ?? EMPTY_SECRET,
		teamsTenantId: existing?.teamsTenantId ?? '',
		teamsLlmProvider: modelProvider ?? '',
		teamsLlmModelId: modelId ?? '',
		teamsLlmConfigId: llmConfigId ?? undefined,
	}));
};

export const deleteProjectTeamsConfig = async (projectId: string): Promise<void> => {
	await db.update(s.project).set({ teamsSettings: null }).where(eq(s.project.id, projectId)).execute();
};

export interface TeamsConfig {
	projectId: string;
	appId: string;
	appPassword: string;
	tenantId: string;
	redirectUrl: string;
	modelSelection?: LlmSelectedModel;
}
