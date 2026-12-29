import { getTableColumns, isNotNull, sql } from 'drizzle-orm';
import type { SQLiteTable } from 'drizzle-orm/sqlite-core';

import { db } from '../db/db';

export interface EncryptedColumn {
	table: SQLiteTable;
	field: string;
}

/** The stored ciphertexts, including those of columns that decrypt themselves when read normally. */
export const listCiphertexts = async ({ table, field }: EncryptedColumn): Promise<string[]> => {
	const column = getTableColumns(table)[field];
	const rows = await db
		.select({ ciphertext: sql<string>`${column}` })
		.from(table)
		.where(isNotNull(column))
		.execute();
	return rows.map((row) => row.ciphertext);
};

/** Ciphertexts are unique, so a row the app wrote to in the meantime no longer matches and is left alone. */
export const replaceCiphertext = async (
	{ table, field }: EncryptedColumn,
	ciphertext: string,
	replacement: string,
): Promise<void> => {
	const { [field]: column, updatedAt } = getTableColumns(table);
	await db
		.update(table)
		.set({ [field]: sql`${replacement}`, ...(updatedAt && { updatedAt: sql`${updatedAt}` }) })
		.where(sql`${column} = ${ciphertext}`)
		.execute();
};
