import {
	type MemberUserAttributes,
	normalizeProjectUserAttributes,
	parseStoredMemberUserAttributes,
	parseStoredProjectUserAttributes,
	type ProjectUserAttributes,
} from '@nao/shared';
import { and, eq, isNotNull } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db, type Lockable } from '../db/db';
import dbConfig, { Dialect } from '../db/dbConfig';

export interface MemberAttributeContext {
	definitions: ProjectUserAttributes;
	stored: MemberUserAttributes;
	user: { id: string; email: string };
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
 * a project without a member row, so stored values are optional.
 */
export async function getMemberAttributeContext(
	projectId: string,
	userId: string,
): Promise<MemberAttributeContext | null> {
	const [row] = await db
		.select({
			definitions: s.project.userAttributes,
			stored: s.projectMember.attributes,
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
		stored: parseStoredMemberUserAttributes(row.stored),
		user: { id: userId, email: row.email },
	};
}

export async function listAttributeProjectsOfMember(
	userId: string,
): Promise<Array<{ projectId: string; definitions: ProjectUserAttributes }>> {
	const rows = await db
		.select({ projectId: s.project.id, definitions: s.project.userAttributes })
		.from(s.projectMember)
		.innerJoin(s.project, eq(s.project.id, s.projectMember.projectId))
		.where(and(eq(s.projectMember.userId, userId), isNotNull(s.project.userAttributes)))
		.execute();
	return rows
		.map((row) => ({ projectId: row.projectId, definitions: parseStoredProjectUserAttributes(row.definitions) }))
		.filter((row) => row.definitions.attributes.length > 0);
}

export async function listProjectMemberIds(projectId: string): Promise<string[]> {
	const rows = await db
		.select({ userId: s.projectMember.userId })
		.from(s.projectMember)
		.where(eq(s.projectMember.projectId, projectId))
		.execute();
	return rows.map((row) => row.userId);
}

/** Rewrites one member's stored values under a row lock, so a sign-in sync and an admin override never overwrite each other. */
export async function updateMemberUserAttributes(
	projectId: string,
	userId: string,
	update: (current: MemberUserAttributes) => MemberUserAttributes,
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
				.set({ attributes: update(parseStoredMemberUserAttributes(member.attributes)) })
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
			.set({ attributes: update(parseStoredMemberUserAttributes(member.attributes)) })
			.where(memberFilter(projectId, userId))
			.run();
		return true;
	});
}

function memberFilter(projectId: string, userId: string) {
	return and(eq(s.projectMember.projectId, projectId), eq(s.projectMember.userId, userId));
}
