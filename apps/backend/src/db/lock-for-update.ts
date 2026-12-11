import type { Lockable } from './db';
import dbConfig, { Dialect } from './dbConfig';

/** Row lock for Postgres; SQLite already serialises write transactions. */
export const lockForUpdate = <Query extends { execute(): unknown }>(query: Query): Query =>
	dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('update') : query;
