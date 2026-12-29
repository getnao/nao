import type { LlmSelectedModel } from '@nao/shared/types';
import { and, eq } from 'drizzle-orm';

import s, { type DBProject } from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { lockForUpdate } from '../db/lock-for-update';
import { llmProviderSchema } from '../types/llm';
import { takeFirstOrThrow } from '../utils/queries';
import { notDeactivatedProjectsFilter } from './project.queries';

/** The provider settings blobs on `project` that hold more than one writer-editable field. */
export type ProjectMessagingSettingsKey =
	| 'slackSettings'
	| 'teamsSettings'
	| 'telegramSettings'
	| 'mattermostSettings'
	| 'whatsappSettings'
	| 'discordSettings';

/**
 * Rebuilds one of a project's messaging settings blobs in a transaction.
 *
 * The body is written twice because the SQLite drivers are synchronous: better-sqlite3 rejects a
 * Promise-returning transaction callback outright, and Bun commits before an async body's awaited
 * writes run, so an async callback silently loses the transaction. Postgres needs the async form.
 */
export const updateProjectSettings = async <K extends ProjectMessagingSettingsKey>(
	projectId: string,
	key: K,
	build: (existing: DBProject[K]) => DBProject[K] | undefined,
	options?: { activeOnly: boolean },
): Promise<DBProject> => {
	const updateFilter = and(
		eq(s.project.id, projectId),
		options?.activeOnly ? notDeactivatedProjectsFilter() : undefined,
	);
	const updateValues = (project: DBProject): { [P in K]: DBProject[P] } | undefined => {
		const settings = build(project[key]);
		return settings === undefined ? undefined : ({ [key]: settings } as { [P in K]: DBProject[P] });
	};

	return db.transaction((tx) => {
		if (dbConfig.dialect === Dialect.Postgres) {
			return (async () => {
				const project = await takeFirstOrThrow(
					lockForUpdate(tx.select().from(s.project).where(eq(s.project.id, projectId))).execute(),
					`Project not found: ${projectId}`,
				);
				const values = updateValues(project);
				if (!values) {
					return project;
				}
				const [updated] = await tx.update(s.project).set(values).where(updateFilter).returning().execute();
				return updated ?? project;
			})();
		}

		const current = tx.select().from(s.project).where(eq(s.project.id, projectId)).get();
		if (!current) {
			throw new Error(`Project not found: ${projectId}`);
		}
		const values = updateValues(current);
		if (!values) {
			return current;
		}
		return tx.update(s.project).set(values).where(updateFilter).returning().get() ?? current;
	});
};

/** A model selection stored as loose strings in project settings, dropped when the provider is unknown. */
export function toLlmSelectedModel(
	provider: string | null | undefined,
	modelId: string | null | undefined,
	llmConfigId?: string,
): LlmSelectedModel | undefined {
	if (!provider || !modelId) {
		return undefined;
	}
	const parsed = llmProviderSchema.safeParse(provider);
	return parsed.success ? { provider: parsed.data, modelId, ...(llmConfigId && { llmConfigId }) } : undefined;
}
