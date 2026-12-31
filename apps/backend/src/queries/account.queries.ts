import { and, eq, inArray, isNotNull, or } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import { runStepsInTransaction, write } from '../db/query-steps';
import type { StoredSecret } from '../types/stored-secret';
import { openSecret } from '../utils/secret-vault';

const CREDENTIAL_PROVIDER_ID = 'credential';

export const getAccountById = async (userId: string): Promise<{ id: string; password: string | null } | null> => {
	const [account] = await db
		.select({ id: s.account.id, password: s.account.password })
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, CREDENTIAL_PROVIDER_ID)))
		.execute();

	return account ?? null;
};

export const getIdToken = async (userId: string, providerId: string): Promise<string | null> => {
	const [account] = await db
		.select({ idToken: s.account.idToken })
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, providerId)))
		.limit(1)
		.execute();

	return openToken(userId, account?.idToken);
};

export interface LoginTokens {
	idToken: string | null;
	accessToken: string | null;
	accessTokenExpiresAt: Date | null;
}

export const getLoginTokens = async (userId: string, providerId: string): Promise<LoginTokens | null> => {
	const [account] = await db
		.select({
			idToken: s.account.idToken,
			accessToken: s.account.accessToken,
			accessTokenExpiresAt: s.account.accessTokenExpiresAt,
		})
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, providerId)))
		.limit(1)
		.execute();

	return account
		? {
				...account,
				idToken: await openToken(userId, account.idToken),
				accessToken: await openToken(userId, account.accessToken),
			}
		: null;
};

export const getRefreshToken = async (userId: string, providerId: string): Promise<string | null> => {
	const [account] = await db
		.select({ refreshToken: s.account.refreshToken })
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, providerId)))
		.limit(1)
		.execute();

	return openToken(userId, account?.refreshToken);
};

/** Forgets the sign-in tokens of every account of these providers; the accounts themselves stay. */
export const clearAccountTokens = async (providerIds: string[]): Promise<void> => {
	await db
		.update(s.account)
		.set({
			accessToken: null,
			refreshToken: null,
			idToken: null,
			accessTokenExpiresAt: null,
			refreshTokenExpiresAt: null,
		})
		.where(
			and(
				inArray(s.account.providerId, providerIds),
				or(isNotNull(s.account.accessToken), isNotNull(s.account.refreshToken), isNotNull(s.account.idToken)),
			),
		)
		.execute();
};

export const hasAccountForProvider = async (userId: string, providerId: string): Promise<boolean> => {
	const [account] = await db
		.select({ id: s.account.id })
		.from(s.account)
		.where(and(eq(s.account.userId, userId), eq(s.account.providerId, providerId)))
		.limit(1)
		.execute();

	return !!account;
};

export const updateAccountPassword = async (
	accountId: string,
	hashedPassword: string,
	userId: string,
	needToResetPassword = true,
): Promise<void> => {
	await runStepsInTransaction(function* () {
		yield* write((executor) =>
			executor.update(s.account).set({ password: hashedPassword }).where(eq(s.account.id, accountId)),
		);
		yield* write((executor) =>
			executor.update(s.user).set({ requiresPasswordReset: needToResetPassword }).where(eq(s.user.id, userId)),
		);
	});
};

async function openToken(userId: string, stored: StoredSecret | null | undefined): Promise<string | null> {
	return stored ? openSecret({ userId }, stored) : null;
}
