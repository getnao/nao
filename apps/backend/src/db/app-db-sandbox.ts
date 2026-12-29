import { createHash, createHmac, randomUUID } from 'node:crypto';

import postgres from 'postgres';

import { env } from '../env';
import type { CostLookupTuple } from '../queries/usage.queries';
import { getScopedViews } from './app-db-views';
import dbConfig from './dbConfig';

const SCHEMA = 'nao_admin_mode';
const PROVISION_LOCK = 'nao_admin_mode_provision';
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

interface QueryLogin {
	role: string;
	/** Only set when nao manages the login itself, as opposed to `ADMIN_MODE_DB_URI`. */
	password?: string;
}

let ownerClient: postgres.Sql | undefined;
let configuredLogin: QueryLogin | undefined;

/**
 * Runs untrusted SQL on Postgres. PostgreSQL's own permissions are the boundary, not the SQL validator:
 * - The SQL runs on a separate login that owns nothing and can only read the scoped views. It is never the app's
 *   login with a `SET ROLE`, which SQL can undo.
 * - The views only show the project that the app leased to the current connection. The login cannot read or write
 *   leases, so SQL cannot change the project, and the login shows no rows without one.
 * - Before each query the login's real permissions are checked, and the query is refused if it can reach more.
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
		return await client.begin('isolation level read committed read only', async (tx) => {
			await tx.unsafe(`SET LOCAL search_path = ${SCHEMA}`);
			await tx`SET LOCAL standard_conforming_strings = on`;
			await tx.unsafe(`SET LOCAL statement_timeout = ${STATEMENT_TIMEOUT_MS}`);
			await assertOnlyReadsScopedViews(tx);
			await leaseProject(owner, tx, { leaseId, projectId, modelCosts });
			// The extended protocol accepts a single statement, so the SQL cannot end this transaction.
			const options = { simple: false } as postgres.UnsafeQueryOptions;
			return [...((await tx.unsafe(sql, [], options)) as Record<string, unknown>[])];
		});
	} finally {
		await releaseLease(owner, leaseId);
		await client.end({ timeout: 5 });
	}
}

/** The views depend on the app tables and would block migrations that change them. The next query recreates them. */
export async function dropAppDbSandbox(owner: postgres.Sql): Promise<void> {
	await owner.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
}

function getOwnerClient(): postgres.Sql {
	ownerClient ??= postgres(dbConfig.dbUrl, {
		ssl: env.DB_SSL ? 'require' : undefined,
		max: 2,
		idle_timeout: OWNER_IDLE_TIMEOUT_S,
		onnotice: () => {},
	});
	return ownerClient;
}

function openQueryClient({ role, password }: QueryLogin): postgres.Sql {
	return postgres(env.ADMIN_MODE_DB_URI ?? dbConfig.dbUrl, {
		ssl: env.DB_SSL ? 'require' : undefined,
		max: 1,
		types: NAIVE_DATE_TYPES,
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
	try {
		await owner.begin(async (tx) => {
			await tx`SELECT pg_advisory_xact_lock(hashtext(${PROVISION_LOCK}))`;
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
		password: createHmac('sha256', env.BETTER_AUTH_SECRET).update(`${SCHEMA}:${database}`).digest('hex'),
	};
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

async function provision(tx: postgres.TransactionSql, login: QueryLogin, fingerprint: string): Promise<void> {
	if (login.password) {
		const [existing] = await tx`SELECT 1 FROM pg_roles WHERE rolname = ${login.role}`;
		await tx.unsafe(
			`${existing ? 'ALTER' : 'CREATE'} ROLE ${quoteIdentifier(login.role)} LOGIN PASSWORD '${login.password}'`,
		);
	}
	await tx.unsafe(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
	await tx.unsafe(`CREATE SCHEMA ${SCHEMA}`);
	await tx`SELECT set_config('search_path', ${`${SCHEMA}, `} || current_setting('search_path'), true)`;
	for (const statement of sandboxStatements(login.role)) {
		await tx.unsafe(statement);
	}
	await tx.unsafe(`COMMENT ON SCHEMA ${SCHEMA} IS '${fingerprint}'`);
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

/** Objects that belong to an extension are left out: they hold no app data and some are readable by every login. */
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
