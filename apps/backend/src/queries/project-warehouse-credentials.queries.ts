import { and, eq, isNull } from 'drizzle-orm';

import type { DBProjectWarehouseCredentials } from '../db/abstractSchema';
import s from '../db/abstractSchema';
import { db } from '../db/db';
import type { WarehouseProvider } from '../types/warehouse';

export async function upsertProjectWarehouseCredentials(
	projectId: string,
	connectionName: string,
	provider: WarehouseProvider,
	encryptedCredentials: string,
): Promise<void> {
	await db
		.insert(s.projectWarehouseCredentials)
		.values({ projectId, connectionName, provider, encryptedCredentials })
		.onConflictDoUpdate({
			target: [s.projectWarehouseCredentials.projectId, s.projectWarehouseCredentials.connectionName],
			set: {
				provider,
				encryptedCredentials,
				updatedAt: new Date(),
			},
		})
		.execute();
}

export async function getProjectWarehouseCredentials(
	projectId: string,
	connectionName: string,
): Promise<DBProjectWarehouseCredentials | null> {
	const [credentials] = await db
		.select()
		.from(s.projectWarehouseCredentials)
		.where(
			and(
				eq(s.projectWarehouseCredentials.projectId, projectId),
				eq(s.projectWarehouseCredentials.connectionName, connectionName),
			),
		)
		.execute();
	return credentials ?? null;
}

export async function listProjectWarehouseCredentialsByIdentity(
	projectId: string,
	orgId: string | null,
): Promise<DBProjectWarehouseCredentials[]> {
	const rows = await db
		.select({ credentials: s.projectWarehouseCredentials })
		.from(s.projectWarehouseCredentials)
		.innerJoin(s.project, eq(s.project.id, s.projectWarehouseCredentials.projectId))
		.where(
			and(
				eq(s.projectWarehouseCredentials.projectId, projectId),
				orgId === null ? isNull(s.project.orgId) : eq(s.project.orgId, orgId),
			),
		)
		.orderBy(s.projectWarehouseCredentials.connectionName)
		.execute();
	return rows.map(({ credentials }) => credentials);
}

export function listProjectWarehouseCredentials(projectId: string) {
	return db
		.select()
		.from(s.projectWarehouseCredentials)
		.where(eq(s.projectWarehouseCredentials.projectId, projectId))
		.execute();
}

export function deleteProjectWarehouseCredentials(projectId: string, connectionName: string): Promise<void> {
	return db
		.delete(s.projectWarehouseCredentials)
		.where(
			and(
				eq(s.projectWarehouseCredentials.projectId, projectId),
				eq(s.projectWarehouseCredentials.connectionName, connectionName),
			),
		)
		.execute();
}
