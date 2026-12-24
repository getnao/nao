import { and, eq, gt, isNull, lte } from 'drizzle-orm';

import type { DBMcpAppSession } from '../db/abstractSchema';
import s from '../db/abstractSchema';
import { db } from '../db/db';

export const insertMcpAppCode = async (code: {
	userId: string;
	projectId: string;
	codeHash: string;
	expiresAt: Date;
}): Promise<void> => {
	await db.insert(s.mcpAppSession).values(code).execute();
};

/** Swaps an unexpired, unused code for a token in one conditional update, so a code works only once. */
export const redeemMcpAppCode = async (
	codeHash: string,
	tokenHash: string,
	expiresAt: Date,
): Promise<DBMcpAppSession | null> => {
	const [redeemed] = await db
		.update(s.mcpAppSession)
		.set({ codeHash: null, tokenHash, expiresAt })
		.where(
			and(
				eq(s.mcpAppSession.codeHash, codeHash),
				isNull(s.mcpAppSession.tokenHash),
				gt(s.mcpAppSession.expiresAt, new Date()),
			),
		)
		.returning()
		.execute();
	return redeemed ?? null;
};

export const getLiveMcpAppSessionByTokenHash = async (tokenHash: string): Promise<DBMcpAppSession | null> => {
	const [session] = await db
		.select()
		.from(s.mcpAppSession)
		.where(and(eq(s.mcpAppSession.tokenHash, tokenHash), gt(s.mcpAppSession.expiresAt, new Date())))
		.execute();
	return session ?? null;
};

export const deleteExpiredMcpAppSessions = async (userId: string): Promise<void> => {
	await db
		.delete(s.mcpAppSession)
		.where(and(eq(s.mcpAppSession.userId, userId), lte(s.mcpAppSession.expiresAt, new Date())))
		.execute();
};
