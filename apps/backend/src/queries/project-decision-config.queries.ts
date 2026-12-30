import { and, eq } from 'drizzle-orm';

import s, {
	DBProjectDecisionConfig,
	NewProjectDecisionConfig,
	StoredProjectDecisionConfig,
} from '../db/abstractSchema';
import { db } from '../db/db';
import type { DecisionProvider } from '../types/decision';
import { openCredential, openSecrets, sealCredential, sealSecrets } from '../utils/secret-vault';

export const getProjectDecisionConfigs = async (projectId: string): Promise<DBProjectDecisionConfig[]> => {
	const configs = await db
		.select()
		.from(s.projectDecisionConfig)
		.where(eq(s.projectDecisionConfig.projectId, projectId))
		.execute();
	return Promise.all(configs.map(openConfig));
};

export const upsertProjectDecisionConfig = async (
	config: Pick<NewProjectDecisionConfig, 'projectId' | 'provider' | 'apiKey' | 'credentials' | 'baseUrl'>,
): Promise<DBProjectDecisionConfig> => {
	const owner = { projectId: config.projectId };
	const secrets = {
		apiKey: config.apiKey ? await sealCredential(owner, config.apiKey) : config.apiKey,
		credentials: config.credentials ? await sealSecrets(owner, config.credentials) : config.credentials,
	};
	const [saved] = await db
		.insert(s.projectDecisionConfig)
		.values({ ...config, ...secrets })
		.onConflictDoUpdate({
			target: [s.projectDecisionConfig.projectId, s.projectDecisionConfig.provider],
			set: { ...secrets, baseUrl: config.baseUrl },
		})
		.returning()
		.execute();
	return openConfig(saved);
};

export const deleteProjectDecisionConfig = async (projectId: string, provider: DecisionProvider): Promise<void> => {
	await db
		.delete(s.projectDecisionConfig)
		.where(and(eq(s.projectDecisionConfig.projectId, projectId), eq(s.projectDecisionConfig.provider, provider)))
		.execute();
};

async function openConfig(config: StoredProjectDecisionConfig): Promise<DBProjectDecisionConfig> {
	const owner = { projectId: config.projectId };
	return {
		...config,
		apiKey: config.apiKey ? await openCredential(owner, config.apiKey) : config.apiKey,
		credentials: config.credentials && (await openSecrets(owner, config.credentials)),
	};
}
