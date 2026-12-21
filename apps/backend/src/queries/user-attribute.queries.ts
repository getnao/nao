import {
	normalizeProjectUserAttributes,
	parseStoredProjectUserAttributes,
	parseStoredSyncedUserAttributes,
	parseStoredUserAttributeOverrides,
	type ProjectUserAttributes,
	type StoredUserAttributeValues,
	type SyncedUserAttributes,
	type UserAttributeDefinition,
	type UserAttributeOverrides,
} from '@nao/shared';
import { and, eq, isNotNull } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db, type Lockable } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';

export interface MemberAttributeContext {
	definitions: ProjectUserAttributes;
	stored: StoredUserAttributeValues;
	user: { id: string; email: string };
	isProjectMember: boolean;
}

export async function getProjectUserAttributes(projectId: string): Promise<ProjectUserAttributes | null> {
	const [project] = await db
		.select({ userAttributes: s.project.userAttributes })
		.from(s.project)
		.where(eq(s.project.id, projectId))
		.limit(1)
		.execute();
	return project ? parseStoredProjectUserAttributes(project.userAttributes) : null;
}

export async function updateProjectUserAttributes(
	projectId: string,
	definitions: ProjectUserAttributes,
): Promise<ProjectUserAttributes> {
	const normalized = normalizeProjectUserAttributes(definitions);
	await db
		.update(s.project)
		.set({ userAttributes: normalized, updatedAt: new Date() })
		.where(eq(s.project.id, projectId))
		.execute();
	return normalized;
}

/**
 * What resolving one user's attribute values needs, or `null` when the project or user does not exist. Org admins reach
 * a project without a member row, so overrides are optional.
 */
export async function getMemberAttributeContext(
	projectId: string,
	userId: string,
): Promise<MemberAttributeContext | null> {
	const [row] = await db
		.select({
			definitions: s.project.userAttributes,
			memberId: s.projectMember.userId,
			overrides: s.projectMember.attributes,
			synced: s.user.syncedAttributes,
			email: s.user.email,
		})
		.from(s.project)
		.innerJoin(s.user, eq(s.user.id, userId))
		.leftJoin(s.projectMember, memberFilter(projectId, userId))
		.where(eq(s.project.id, projectId))
		.limit(1)
		.execute();
	if (!row) {
		return null;
	}
	return {
		definitions: parseStoredProjectUserAttributes(row.definitions),
		stored: {
			overrides: parseStoredUserAttributeOverrides(row.overrides),
			synced: parseStoredSyncedUserAttributes(row.synced),
		},
		user: { id: userId, email: row.email },
		isProjectMember: row.memberId !== null,
	};
}

/** Every attribute any project defines, so a sign-in stores the claims the user may need in any project. */
export async function listAllUserAttributeDefinitions(): Promise<UserAttributeDefinition[]> {
	const rows = await db
		.select({ definitions: s.project.userAttributes })
		.from(s.project)
		.where(isNotNull(s.project.userAttributes))
		.execute();
	return rows.flatMap((row) => parseStoredProjectUserAttributes(row.definitions).attributes);
}

/** Rewrites the user's synced values under a row lock, so two sign-ins at once never restore each other's old values. */
export async function updateUserSyncedAttributes(
	userId: string,
	update: (current: SyncedUserAttributes) => SyncedUserAttributes,
): Promise<void> {
	const filter = eq(s.user.id, userId);
	if (dbConfig.dialect === Dialect.Postgres) {
		await db.transaction(async (transaction) => {
			const query = transaction.select({ synced: s.user.syncedAttributes }).from(s.user).where(filter).limit(1);
			const [user] = await (query as typeof query & Lockable<typeof query>).for('update').execute();
			if (user) {
				await transaction
					.update(s.user)
					.set({ syncedAttributes: update(parseStoredSyncedUserAttributes(user.synced)) })
					.where(filter)
					.execute();
			}
		});
		return;
	}
	db.transaction((transaction) => {
		const [user] = transaction
			.select({ synced: s.user.syncedAttributes })
			.from(s.user)
			.where(filter)
			.limit(1)
			.all();
		if (user) {
			transaction
				.update(s.user)
				.set({ syncedAttributes: update(parseStoredSyncedUserAttributes(user.synced)) })
				.where(filter)
				.run();
		}
	});
}

/** Rewrites one member's overrides under a row lock, so two admins saving at once never drop each other's values. */
export async function updateMemberAttributeOverrides(
	projectId: string,
	userId: string,
	update: (current: UserAttributeOverrides) => UserAttributeOverrides,
): Promise<boolean> {
	if (dbConfig.dialect === Dialect.Postgres) {
		return db.transaction(async (transaction) => {
			const query = transaction
				.select({ attributes: s.projectMember.attributes })
				.from(s.projectMember)
				.where(memberFilter(projectId, userId))
				.limit(1);
			const [member] = await (query as typeof query & Lockable<typeof query>).for('update').execute();
			if (!member) {
				return false;
			}
			await transaction
				.update(s.projectMember)
				.set({ attributes: update(parseStoredUserAttributeOverrides(member.attributes)) })
				.where(memberFilter(projectId, userId))
				.execute();
			return true;
		});
	}
	return db.transaction((transaction) => {
		const [member] = transaction
			.select({ attributes: s.projectMember.attributes })
			.from(s.projectMember)
			.where(memberFilter(projectId, userId))
			.limit(1)
			.all();
		if (!member) {
			return false;
		}
		transaction
			.update(s.projectMember)
			.set({ attributes: update(parseStoredUserAttributeOverrides(member.attributes)) })
			.where(memberFilter(projectId, userId))
			.run();
		return true;
	});
}

function memberFilter(projectId: string, userId: string) {
	return and(eq(s.projectMember.projectId, projectId), eq(s.projectMember.userId, userId));
}
