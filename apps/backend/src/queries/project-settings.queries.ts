import type { LlmSelectedModel } from '@nao/shared/types';
import { eq } from 'drizzle-orm';

import s, { type DBProject } from '../db/abstractSchema';
import { db } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';
import { lockForUpdate } from '../db/lock-for-update';
import { llmProviderSchema } from '../types/llm';
import {
	MESSAGING_SECRET_FIELDS,
	type MessagingSettings,
	type ProjectMessagingSettingsKey,
} from '../types/messaging-provider';
import { logger, serializeError } from '../utils/logger';
import { takeFirstOrThrow } from '../utils/queries';
import { openFields } from '../utils/secret-vault';

/**
 * Rebuilds one of a project's messaging settings blobs in a transaction. Secrets stay as they are
 * stored: `build` keeps the existing ones and gets new ones already sealed.
 *
 * The body is written twice because the SQLite drivers are synchronous: better-sqlite3 rejects a
 * Promise-returning transaction callback outright, and Bun commits before an async body's awaited
 * writes run, so an async callback silently loses the transaction. Postgres needs the async form.
 */
export const updateProjectSettings = async <K extends ProjectMessagingSettingsKey>(
	projectId: string,
	key: K,
	build: (existing: DBProject[K]) => DBProject[K] | undefined,
): Promise<DBProject> => {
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
				return takeFirstOrThrow(
					tx.update(s.project).set(values).where(eq(s.project.id, projectId)).returning().execute(),
					`Project not found: ${projectId}`,
				);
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
		return tx.update(s.project).set(values).where(eq(s.project.id, projectId)).returning().get() ?? current;
	});
};

/** The settings of a project with their secrets decrypted. */
export const openProjectSettings = async <K extends ProjectMessagingSettingsKey>(
	project: DBProject,
	key: K,
): Promise<MessagingSettings[K] | null> => {
	const stored = project[key];
	if (!stored) {
		return null;
	}
	return openFields<MessagingSettings[K], never>(
		{ projectId: project.id },
		stored as never,
		MESSAGING_SECRET_FIELDS[key] as readonly string[] as readonly never[],
	);
};

/** The settings of every project that has some. One unreadable project does not take the others down. */
export const listOpenedProjectSettings = async <K extends ProjectMessagingSettingsKey>(
	key: K,
): Promise<{ projectId: string; settings: MessagingSettings[K] }[]> => {
	const projects = await db.select().from(s.project).execute();
	const opened = await Promise.all(
		projects.map(async (project) => {
			try {
				const settings = await openProjectSettings(project, key);
				return settings && { projectId: project.id, settings };
			} catch (error) {
				logger.error(`Failed to decrypt the ${key} of project ${project.id}`, {
					source: 'system',
					projectId: project.id,
					context: { error: serializeError(error) },
				});
				return null;
			}
		}),
	);
	return opened.filter((entry) => entry !== null);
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
