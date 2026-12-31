import type { MemberStatus } from '@nao/shared/types';
import { and, count, eq, gt, inArray, isNotNull, isNull, lt, ne, or, sql } from 'drizzle-orm';

import s, { NewAccount, NewUser, User } from '../db/abstractSchema';
import { db } from '../db/db';
import { rows, runStepsInTransaction, write } from '../db/query-steps';
import {
	generateMessagingLinkCode,
	hashMessagingLinkCode,
	MESSAGING_LINK_CODE_TTL_MS,
} from '../utils/messaging-link-code';
import { takeFirstOrThrow } from '../utils/queries';
import { openSecret, sealSecret } from '../utils/secret-vault';

export const userMemberStatus = sql<MemberStatus>`case when ${s.user.requiresPasswordReset} then 'invited' else 'active' end`;

/** SSO and social users have no credential account, so an admin cannot reset their password. */
export const userHasPassword = sql<boolean>`exists (
	select 1 from ${s.account}
	where ${s.account.userId} = ${s.user.id}
	and ${s.account.providerId} = 'credential'
	and ${s.account.password} is not null
)`.mapWith(Boolean);

export const INVITATION_TTL_DAYS = 7;

export const getUser = async (identifier: { id: string } | { email: string }): Promise<User | null> => {
	const condition = 'id' in identifier ? eq(s.user.id, identifier.id) : eq(s.user.email, identifier.email);

	const [user] = await db.select().from(s.user).where(condition).execute();

	return user ?? null;
};

export const hasUserSession = async (userId: string): Promise<boolean> => {
	const [session] = await db
		.select({ id: s.session.id })
		.from(s.session)
		.where(and(eq(s.session.userId, userId), gt(s.session.expiresAt, new Date())))
		.limit(1)
		.execute();
	return Boolean(session);
};

export const getUserProfile = async (
	userId: string,
): Promise<{ id: string; name: string; email: string; image: string | null } | null> => {
	const [user] = await db
		.select({ id: s.user.id, name: s.user.name, email: s.user.email, image: s.user.image })
		.from(s.user)
		.where(eq(s.user.id, userId))
		.execute();
	return user ?? null;
};

export const getUserName = async (userId: string): Promise<string | null> => {
	const [user] = await db.select({ name: s.user.name }).from(s.user).where(eq(s.user.id, userId)).execute();
	return user ? user.name : null;
};

export const getUserNames = async (userIds: string[]): Promise<Map<string, string>> => {
	if (userIds.length === 0) {
		return new Map();
	}
	const users = await db
		.select({ id: s.user.id, name: s.user.name })
		.from(s.user)
		.where(inArray(s.user.id, userIds))
		.execute();
	return new Map(users.map((user) => [user.id, user.name]));
};

export const getUsersByIds = async (userIds: string[]): Promise<Array<{ id: string; name: string; email: string }>> => {
	if (userIds.length === 0) {
		return [];
	}
	return db
		.select({ id: s.user.id, name: s.user.name, email: s.user.email })
		.from(s.user)
		.where(inArray(s.user.id, userIds))
		.execute();
};

export const updateUser = async (id: string, name: string): Promise<void> => {
	await db.update(s.user).set({ name }).where(eq(s.user.id, id)).execute();
};

/** Whether every organization and project membership of the user sits inside the given organization. */
export const isUserConfinedToOrganization = async (userId: string, orgId: string | null): Promise<boolean> => {
	const [foreignOrgMembership] = await db
		.select({ orgId: s.orgMember.orgId })
		.from(s.orgMember)
		.where(and(eq(s.orgMember.userId, userId), orgId === null ? undefined : ne(s.orgMember.orgId, orgId)))
		.limit(1)
		.execute();
	if (foreignOrgMembership) {
		return false;
	}

	const outsideOrganization =
		orgId === null ? isNotNull(s.project.orgId) : or(isNull(s.project.orgId), ne(s.project.orgId, orgId));
	const [foreignProjectMembership] = await db
		.select({ projectId: s.projectMember.projectId })
		.from(s.projectMember)
		.innerJoin(s.project, eq(s.project.id, s.projectMember.projectId))
		.where(and(eq(s.projectMember.userId, userId), outsideOrganization))
		.limit(1)
		.execute();
	return !foreignProjectMembership;
};

/**
 * Signup screening holds an account by deactivating it as of its creation; any other deactivation
 * comes later, so it is never mistaken for a hold.
 */
const isHeldSignup = eq(s.user.deactivatedAt, s.user.createdAt);

/** Held accounts by id; `afterId` is the last account of the previous page. */
export const listHeldSignups = async (limit: number, afterId?: string) => {
	return db
		.select({ id: s.user.id, email: s.user.email })
		.from(s.user)
		.where(and(isHeldSignup, afterId ? gt(s.user.id, afterId) : undefined))
		.orderBy(s.user.id)
		.limit(limit)
		.execute();
};

export const releaseHeldSignup = async (userId: string): Promise<boolean> => {
	const released = await db
		.update(s.user)
		.set({ deactivatedAt: null })
		.where(and(eq(s.user.id, userId), isHeldSignup))
		.returning({ id: s.user.id })
		.execute();
	return released.length > 0;
};

export const isUserDeactivated = async (userId: string): Promise<boolean> => {
	const [user] = await db
		.select({ deactivatedAt: s.user.deactivatedAt })
		.from(s.user)
		.where(eq(s.user.id, userId))
		.execute();
	return Boolean(user?.deactivatedAt);
};

export const getUserMemoryEnabled = async (userId: string): Promise<boolean> => {
	const user = await takeFirstOrThrow(
		db.select({ memoryEnabled: s.user.memoryEnabled }).from(s.user).where(eq(s.user.id, userId)).execute(),
	);

	return user.memoryEnabled;
};

export const setUserMemoryEnabled = async (userId: string, memoryEnabled: boolean): Promise<void> => {
	await db.update(s.user).set({ memoryEnabled }).where(eq(s.user.id, userId)).execute();
};

export const markEmailVerified = async (userId: string): Promise<boolean> => {
	const [updated] = await db
		.update(s.user)
		.set({ emailVerified: true })
		.where(and(eq(s.user.id, userId), eq(s.user.emailVerified, false)))
		.returning({ id: s.user.id })
		.execute();
	return Boolean(updated);
};

export const countUsers = async (): Promise<number> => {
	const [result] = await db.select({ count: count() }).from(s.user).execute();
	return result?.count ?? 0;
};

export const listAllUsers = async (): Promise<Array<{ id: string; name: string; email: string }>> => {
	return db.select({ id: s.user.id, name: s.user.name, email: s.user.email }).from(s.user).execute();
};

export const getFirstUser = async (): Promise<User | null> => {
	const [user] = await db.select().from(s.user).limit(1).execute();
	return user ?? null;
};

/** Finds who a linking code belongs to and voids it in the same statement, so it can only be used once. */
export const consumeMessagingProviderCode = async (code: string): Promise<User | null> => {
	const [user] = await db
		.update(s.user)
		.set({ messagingProviderCode: null, messagingProviderCodeExpiresAt: null })
		.where(
			and(
				eq(s.user.messagingProviderCode, hashMessagingLinkCode(code)),
				gt(s.user.messagingProviderCodeExpiresAt, new Date()),
			),
		)
		.returning()
		.execute();
	return user ?? null;
};

export const regenerateMessagingProviderCode = async (userId: string): Promise<string> => {
	const code = generateMessagingLinkCode();
	await db
		.update(s.user)
		.set({
			messagingProviderCode: hashMessagingLinkCode(code),
			messagingProviderCodeExpiresAt: new Date(Date.now() + MESSAGING_LINK_CODE_TTL_MS),
		})
		.where(eq(s.user.id, userId))
		.execute();
	return code;
};

export const getGithubToken = async (userId: string): Promise<string | null> => {
	const [user] = await db
		.select({ githubAccessToken: s.user.githubAccessToken })
		.from(s.user)
		.where(eq(s.user.id, userId))
		.execute();
	return user?.githubAccessToken ? openSecret({ userId }, user.githubAccessToken) : null;
};

export const updateGithubToken = async (userId: string, token: string | null): Promise<void> => {
	const githubAccessToken = token ? await sealSecret({ userId }, token) : null;
	await db.update(s.user).set({ githubAccessToken }).where(eq(s.user.id, userId)).execute();
};

export const getGitlabToken = async (userId: string): Promise<string | null> => {
	const [user] = await db
		.select({ gitlabAccessToken: s.user.gitlabAccessToken })
		.from(s.user)
		.where(eq(s.user.id, userId))
		.execute();
	return user?.gitlabAccessToken ? openSecret({ userId }, user.gitlabAccessToken) : null;
};

export const updateGitlabToken = async (userId: string, token: string | null): Promise<void> => {
	const gitlabAccessToken = token ? await sealSecret({ userId }, token) : null;
	await db.update(s.user).set({ gitlabAccessToken }).where(eq(s.user.id, userId)).execute();
};

export const createUser = async (user: NewUser, account: NewAccount): Promise<User> => {
	return runStepsInTransaction(function* () {
		const [created] = yield* rows((executor) => executor.insert(s.user).values(user).returning());
		yield* write((executor) => executor.insert(s.account).values(account));
		return created;
	});
};

/** Removes users whose temporary password was issued (or re-issued) over a week ago and never replaced. */
export const deleteExpiredInvitations = async (now = new Date()): Promise<number> => {
	const cutoff = new Date(now.getTime() - INVITATION_TTL_DAYS * 24 * 60 * 60 * 1000);
	const deleted = await db
		.delete(s.user)
		.where(
			and(
				eq(s.user.requiresPasswordReset, true),
				lt(s.user.updatedAt, cutoff),
				sql`not exists(select 1 from ${s.session} where ${s.session.userId} = ${s.user.id})`,
				sql`not exists(select 1 from ${s.chat} where ${s.chat.userId} = ${s.user.id})`,
				sql`not exists(select 1 from ${s.chatMessage} where ${s.chatMessage.senderUserId} = ${s.user.id})`,
			),
		)
		.returning({ id: s.user.id })
		.execute();
	return deleted.length;
};
