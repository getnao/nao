import { createHash, createHmac, randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { env } from '../env';
import type { CostLookupTuple } from '../queries/usage.queries';
import { ALLOWED_POSTGRES_APP_DB_FUNCTIONS } from '../utils/app-db-allowlist';
import { getScopedViews } from './app-db-views';
import dbConfig from './dbConfig';

const SCHEMA = 'nao_admin_mode';
const PARSED_QUERY = 'pg_temp.nao_parsed_query';
/** Queries share it, and whoever drops the views takes it alone, before either locks a table. They cannot deadlock. */
const VIEWS_LOCK = 'nao_admin_mode_views';
const STATEMENT_TIMEOUT_MS = 30_000;
const OWNER_IDLE_TIMEOUT_S = 20;
const DATE_OID = 1082;
const TIMESTAMP_OID = 1114;

/**
 * The app tables store `timestamp without time zone`. Parsing those into JS Dates
 * reinterprets them in the server's local zone, which shifts a `date_trunc('day', ...)`
 * bucket onto the previous day once it is serialised back to UTC. Keep them as the
 * strings Postgres returned.
 */
const NAIVE_DATE_TYPES = {
	naiveDate: {
		to: TIMESTAMP_OID,
		from: [DATE_OID, TIMESTAMP_OID],
		serialize: (value: string) => value,
		parse: (value: string) => value,
	},
};

/** Postgres calls these for syntax such as `EXTRACT`, `SIMILAR TO`, `LIKE ... ESCAPE` or `OVERLAPS`. */
const FUNCTIONS_BEHIND_SYNTAX = ['extract', 'similar_to_escape', 'similar_escape', 'like_escape', 'overlaps'];

interface QueryLogin {
	role: string;
	/** Only set when nao manages the login itself, as opposed to `ADMIN_MODE_DB_URI`. */
	password?: string;
}

let ownerClient: postgres.Sql | undefined;
let configuredLogin: QueryLogin | undefined;

/**
 * Runs untrusted SQL on Postgres. PostgreSQL enforces the boundary itself, in two independent ways:
 * - Permissions: the SQL runs on a separate login that owns nothing and can only read the scoped views. The views only
 *   show the project that the app leased to the current connection, and the login cannot read or write leases.
 * - Resolution: every login can also reach system catalogs and functions, which show or signal other sessions. So
 *   Postgres first parses the SQL into a view without running it, and the query is refused if the parsed view uses
 *   anything but the scoped views and harmless functions. That view is what runs, not the SQL text.
 */
export async function runSandboxedPostgresQuery(
	projectId: string,
	sql: string,
	modelCosts: readonly CostLookupTuple[],
): Promise<Record<string, unknown>[]> {
	const owner = getOwnerClient();
	const login = await ensureSandbox(owner);
	const client = openQueryClient(login);
	const leaseId = randomUUID();
	try {
		return await client.begin('isolation level read committed', async (tx) => {
			await tx.unsafe(`SET LOCAL search_path = ${SCHEMA}`);
			await tx`SET LOCAL standard_conforming_strings = on`;
			await tx.unsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
			await tx`SELECT pg_advisory_xact_lock_shared(hashtext(${VIEWS_LOCK}))`;
			await assertOnlyReadsScopedViews(tx);
			const columns = await parseIntoView(tx, sql);
			await assertOnlyUsesScopedViews(tx);
			await tx`SET TRANSACTION READ ONLY`;
			await leaseProject(owner, tx, { leaseId, projectId, modelCosts });
			const rows = await tx.unsafe(`SELECT * FROM ${PARSED_QUERY}`).values();
			// Drops the view, which would otherwise stay on a connection that a pooler reuses.
			await tx`ROLLBACK`;
			return rows.map((row) => Object.fromEntries(columns.map((column, index) => [column, row[index]])));
		});
	} finally {
		await releaseLease(owner, leaseId);
		await client.end({ timeout: 5 });
	}
}

/**
 * The views depend on the app tables and would block migrations that change them. They are dropped first, and the lock
 * keeps a server that is still running from recreating them until the migrations end. The next query recreates them.
 * One connection holds the lock while another migrates, so `owner` needs two.
 */
export async function migrateWithoutAppDbSandbox(owner: postgres.Sql, migrate: () => Promise<void>): Promise<void> {
	await owner.begin(async (tx) => {
		await tx`SET LOCAL idle_in_transaction_session_timeout = 0`;
		await lockViews(tx);
		await owner.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
		await migrate();
	});
}

function getOwnerClient(): postgres.Sql {
	ownerClient ??= openOwnerClient(2);
	return ownerClient;
}

function openOwnerClient(max: number): postgres.Sql {
	return postgres(dbConfig.dbUrl, {
		ssl: env.DB_SSL ? 'require' : undefined,
		max,
		idle_timeout: OWNER_IDLE_TIMEOUT_S,
		onnotice: () => {},
	});
}

function openQueryClient({ role, password }: QueryLogin): postgres.Sql {
	return postgres(env.ADMIN_MODE_DB_URI ?? dbConfig.dbUrl, {
		ssl: env.DB_SSL ? 'require' : undefined,
		max: 1,
		types: NAIVE_DATE_TYPES,
		onnotice: () => {},
		...(password && { username: role, password }),
	}) as unknown as postgres.Sql;
}

async function ensureSandbox(owner: postgres.Sql): Promise<QueryLogin> {
	const login = await resolveQueryLogin(owner);
	const fingerprint = createHash('sha256')
		.update(JSON.stringify([login, sandboxStatements(login.role)]))
		.digest('hex');
	if (await isProvisioned(owner, login, fingerprint)) {
		return login;
	}
	// Its own connection: it waits for running queries, which need the shared ones to take their lease.
	const provisioner = openOwnerClient(1);
	try {
		await provisioner.begin(async (tx) => {
			await lockViews(tx);
			if (!(await isProvisioned(tx, login, fingerprint))) {
				await provision(tx, login, fingerprint);
			}
		});
	} catch (error) {
		throw new Error(
			`Admin mode could not create its isolated database login: ${error instanceof Error ? error.message : error}. ` +
				'Allow the DB_URI user to create roles and schemas, or create an empty login yourself and set ADMIN_MODE_DB_URI.',
			{ cause: error },
		);
	} finally {
		await provisioner.end({ timeout: 5 });
	}
	return login;
}

/** Roles are shared by all databases of a server, so the name carries the database it belongs to. */
async function resolveQueryLogin(owner: postgres.Sql): Promise<QueryLogin> {
	if (env.ADMIN_MODE_DB_URI) {
		configuredLogin ??= await readConfiguredLogin();
		return configuredLogin;
	}
	const [{ database }] = await owner<{ database: string }[]>`SELECT current_database()::text AS database`;
	const suffix = createHash('sha256').update(database).digest('hex').slice(0, 12);
	return {
		role: `${SCHEMA}_${suffix}`,
		password: createLoginPassword(database),
	};
}

/** The suffix satisfies servers that require every kind of character, as Cloud SQL can. */
export function createLoginPassword(database: string): string {
	return `${createHmac('sha256', env.BETTER_AUTH_SECRET).update(`${SCHEMA}:${database}`).digest('hex')}-Aa1`;
}

async function readConfiguredLogin(): Promise<QueryLogin> {
	const client = openQueryClient({ role: '' });
	try {
		const [login] = await client<{ role: string }[]>`SELECT session_user::text AS role`;
		return { role: login.role };
	} finally {
		await client.end({ timeout: 5 });
	}
}

async function isProvisioned(owner: postgres.ISql, { role }: QueryLogin, fingerprint: string): Promise<boolean> {
	const [state] = await owner<{ ready: boolean | null }[]>`
		SELECT obj_description(to_regnamespace(${SCHEMA})::oid, 'pg_namespace') = ${fingerprint}
			AND EXISTS (SELECT 1 FROM pg_roles WHERE rolname = ${role}) AS ready`;
	return state.ready === true;
}

async function lockViews(tx: postgres.TransactionSql): Promise<void> {
	await tx`SELECT pg_advisory_xact_lock(hashtext(${VIEWS_LOCK}))`;
}

async function provision(tx: postgres.TransactionSql, login: QueryLogin, fingerprint: string): Promise<void> {
	if (login.password) {
		await provisionRole(tx, login.role, login.password);
	}
	await tx.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
	await tx.unsafe(`CREATE SCHEMA ${SCHEMA}`);
	await tx`SELECT set_config('search_path', ${`${SCHEMA}, `} || current_setting('search_path'), true)`;
	for (const statement of sandboxStatements(login.role)) {
		await tx.unsafe(statement);
	}
	await tx.unsafe(`COMMENT ON SCHEMA ${SCHEMA} IS '${fingerprint}'`);
}

/** Password policies can refuse to set the same password again, so the role's comment tells which one it has. */
async function provisionRole(tx: postgres.TransactionSql, role: string, password: string): Promise<void> {
	const passwordId = createHash('sha256').update(password).digest('hex');
	const [existing] = await tx<{ password_id: string | null }[]>`
		SELECT shobj_description(oid, 'pg_authid') AS password_id FROM pg_roles WHERE rolname = ${role}`;
	if (existing?.password_id === passwordId) {
		return;
	}
	const name = quoteIdentifier(role);
	await tx.unsafe(`${existing ? 'ALTER' : 'CREATE'} ROLE ${name} LOGIN PASSWORD '${password}'`);
	await tx.unsafe(`COMMENT ON ROLE ${name} IS '${passwordId}'`);
}

/**
 * `security_barrier` makes Postgres filter on the project before it evaluates anything from the query. Without it, a
 * failing cast such as `text::int` can run on another project's row and print its content in the error message.
 */
function sandboxStatements(role: string): string[] {
	const grantee = quoteIdentifier(role);
	return [
		`CREATE TABLE ${SCHEMA}.lease (
			backend_pid integer PRIMARY KEY,
			lease_id text NOT NULL,
			project_id text NOT NULL,
			model_costs jsonb NOT NULL
		)`,
		`CREATE VIEW ${SCHEMA}._scope AS
			SELECT project_id FROM ${SCHEMA}.lease WHERE backend_pid = pg_backend_pid()`,
		`CREATE VIEW ${SCHEMA}._model_cost AS
			SELECT cost->>0 AS provider, cost->>1 AS model_id, cost->>2 AS llm_config_id,
				(cost->>3)::double precision AS input_no_cache, (cost->>4)::double precision AS input_cache_read,
				(cost->>5)::double precision AS input_cache_write, (cost->>6)::double precision AS output
			FROM ${SCHEMA}.lease, jsonb_array_elements(model_costs) AS cost
			WHERE backend_pid = pg_backend_pid()`,
		`GRANT USAGE ON SCHEMA ${SCHEMA} TO ${grantee}`,
		...getScopedViews().flatMap(({ name, body }) => [
			`CREATE VIEW ${SCHEMA}.${name} WITH (security_barrier = true) AS ${body}`,
			`GRANT SELECT ON ${SCHEMA}.${name} TO ${grantee}`,
		]),
	];
}

async function leaseProject(
	owner: postgres.Sql,
	tx: postgres.TransactionSql,
	lease: { leaseId: string; projectId: string; modelCosts: readonly CostLookupTuple[] },
): Promise<void> {
	const [{ pid }] = await tx<{ pid: number }[]>`SELECT pg_backend_pid() AS pid`;
	const costs = owner.json(lease.modelCosts as unknown as postgres.JSONValue);
	await owner`
		INSERT INTO ${owner(SCHEMA)}.lease (backend_pid, lease_id, project_id, model_costs)
		VALUES (${pid}, ${lease.leaseId}, ${lease.projectId}, ${costs})
		ON CONFLICT (backend_pid) DO UPDATE SET
			lease_id = excluded.lease_id, project_id = excluded.project_id, model_costs = excluded.model_costs`;
}

/**
 * Must run after the query's transaction: a migration dropping the views waits for that transaction, and this waits for
 * the migration. It may fail because the views are gone. A leftover lease is overwritten when its connection id is reused.
 */
async function releaseLease(owner: postgres.Sql, leaseId: string): Promise<void> {
	await owner`DELETE FROM ${owner(SCHEMA)}.lease WHERE lease_id = ${leaseId}`.catch(() => {});
}

/**
 * The extended protocol takes a single statement and a view only takes a SELECT, so nothing else gets through.
 * The view numbers its columns because a query may return several with the same name.
 */
async function parseIntoView(tx: postgres.TransactionSql, sql: string): Promise<string[]> {
	const singleStatement = { simple: false } as postgres.UnsafeQueryOptions;
	const { columns } = await tx.unsafe(sql, [], singleStatement).describe();
	if (!columns?.length) {
		throw new Error('Only a query that returns rows can run here.');
	}
	const numberedColumns = columns.map((_, index) => `c${index}`).join(', ');
	await tx.unsafe(`CREATE TEMP VIEW nao_parsed_query (${numberedColumns}) AS ${sql}`, [], singleStatement);
	return columns.map((column) => column.name);
}

/**
 * Reads what Postgres resolved every name of the query to. `can_inspect` guards against a Postgres version that stores
 * parsed queries differently: the inspection must find the function that `_scope` is known to call.
 */
async function assertOnlyUsesScopedViews(tx: postgres.TransactionSql): Promise<void> {
	const scopedViews = getScopedViews().map((view) => view.name);
	const functions = [...ALLOWED_POSTGRES_APP_DB_FUNCTIONS, ...FUNCTIONS_BEHIND_SYNTAX];
	const [{ can_inspect, forbidden }] = await tx<{ can_inspect: boolean; forbidden: string[] | null }[]>`
		WITH used AS (
			SELECT rule.ev_class, node[1] AS kind, node[2]::oid AS id
			FROM pg_catalog.pg_rewrite AS rule,
				regexp_matches(rule.ev_action::text, ':(relid|funcid|aggfnoid|winfnoid|opno) (\\d+)', 'g') AS node
			WHERE rule.ev_class IN (${PARSED_QUERY}::regclass, ${`${SCHEMA}._scope`}::regclass)
		)
		SELECT
			EXISTS (
				SELECT 1 FROM used
				WHERE ev_class = ${`${SCHEMA}._scope`}::regclass AND kind = 'funcid' AND id = 'pg_backend_pid'::regproc
			) AS can_inspect,
			(
				SELECT array_agg(DISTINCT CASE kind
					WHEN 'relid' THEN id::regclass::text
					WHEN 'opno' THEN id::regoper::text
					ELSE id::regproc::text
				END)
				FROM used
				WHERE ev_class = ${PARSED_QUERY}::regclass
					AND id NOT IN (0, ev_class)
					AND NOT CASE kind
						WHEN 'relid' THEN EXISTS (
							SELECT 1 FROM pg_catalog.pg_class
							WHERE oid = id AND relnamespace = ${SCHEMA}::regnamespace AND relname = ANY(${scopedViews})
						)
						WHEN 'opno' THEN EXISTS (
							SELECT 1 FROM pg_catalog.pg_operator
							WHERE oid = id AND oprnamespace = 'pg_catalog'::regnamespace
						)
						ELSE EXISTS (
							SELECT 1 FROM pg_catalog.pg_proc AS function
							WHERE function.oid = id AND pronamespace = 'pg_catalog'::regnamespace AND (
								proname = ANY(${functions})
								OR EXISTS (SELECT 1 FROM pg_catalog.pg_cast WHERE castfunc = function.oid)
							)
						)
					END
			) AS forbidden`;
	if (!can_inspect) {
		throw new Error('Admin mode refused to run: it cannot inspect queries on this Postgres version.');
	}
	if (forbidden) {
		throw new Error(`The query is not allowed to use ${forbidden.join(', ')}.`);
	}
}

/**
 * Objects of an extension are left out because some are readable by every login, so any server with `pg_stat_statements`
 * would be refused. `assertOnlyUsesScopedViews` keeps queries away from them.
 */
async function assertOnlyReadsScopedViews(tx: postgres.TransactionSql): Promise<void> {
	const scopedViews = getScopedViews().map((view) => view.name);
	const [{ privileged, reachable }] = await tx<{ privileged: boolean; reachable: string[] | null }[]>`
		SELECT
			(
				SELECT rolsuper OR rolcreaterole OR rolbypassrls OR rolreplication
					OR session_user <> current_user
					OR EXISTS (SELECT 1 FROM pg_catalog.pg_auth_members WHERE member = login.oid)
				FROM pg_catalog.pg_roles AS login WHERE rolname = session_user
			) AS privileged,
			(
				SELECT array_agg(namespace.nspname || '.' || relation.relname)
				FROM pg_catalog.pg_class AS relation
				JOIN pg_catalog.pg_namespace AS namespace ON namespace.oid = relation.relnamespace
				WHERE relation.relkind IN ('r', 'p', 'v', 'm', 'f')
					AND namespace.nspname NOT IN ('pg_catalog', 'information_schema')
					AND NOT (namespace.nspname = ${SCHEMA} AND relation.relname = ANY(${scopedViews}))
					AND (
						has_table_privilege(relation.oid, 'SELECT, INSERT, UPDATE, DELETE, TRUNCATE')
						OR has_any_column_privilege(relation.oid, 'SELECT, INSERT, UPDATE')
					)
					AND NOT EXISTS (
						SELECT 1 FROM pg_catalog.pg_depend
						WHERE classid = 'pg_catalog.pg_class'::regclass AND objid = relation.oid AND deptype = 'e'
					)
			) AS reachable`;
	if (privileged !== false || reachable) {
		const reason = reachable ? `it can access ${reachable.slice(0, 5).join(', ')}` : 'it has extra privileges';
		throw new Error(`Admin mode refused to run: its database login is not isolated, ${reason}.`);
	}
}

function quoteIdentifier(name: string): string {
	return `"${name.replaceAll('"', '""')}"`;
}
