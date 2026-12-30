import type { Lockable } from './db';
import dbConfig, { Dialect } from './dbConfig';

/** Row lock for Postgres; SQLite already serialises write transactions. */
export const lockForUpdate = <Query extends { execute(): unknown }>(query: Query): Query =>
	dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('update') : query;

/** Like `lockForUpdate`, without blocking inserts that reference the rows through a foreign key. */
export const lockForNoKeyUpdate = <Query extends { execute(): unknown }>(query: Query): Query =>
	dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('no key update') : query;

export const lockForShare = <Query extends { execute(): unknown }>(query: Query): Query =>
	dbConfig.dialect === Dialect.Postgres ? (query as Query & Lockable<Query>).for('share') : query;
