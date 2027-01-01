/** Formats SQL lazily so `sql-formatter` stays out of initial route chunks. */
export async function formatSQLAsync(sql: string, dialect: string = 'sql'): Promise<string> {
	const { formatSQL } = await import('@/lib/sql-formatter');
	return formatSQL(sql, dialect);
}
