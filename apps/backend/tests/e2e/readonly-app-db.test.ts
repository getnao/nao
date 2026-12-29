import Database from 'better-sqlite3';
import pg from 'pg';
import { beforeAll, describe, expect, it } from 'vitest';

import type { AppDbQueryResult } from '../../src/db/readonly-app-db';
import { type E2eClient, useE2eStack } from '../helpers/e2e-server';

const SECRET = 'sk-top-secret';
const OTHER_PROJECT_TEXT = 'other-project-text';
const OWN_TEXT = 'own-project-text';
const QUERY_ID = 'query_admin';
const isPostgres = Boolean(process.env.E2E_POSTGRES_URL);

const stack = useE2eStack();
let client: E2eClient;
let projectId: string;
let runWithoutValidator: (sql: string) => Promise<AppDbQueryResult>;

beforeAll(async () => {
	client = stack.client();
	await client.signUp({ email: 'admin@e2e.test', password: 'Admin-password-1234!', name: 'Admin' });
	const userId = await client.userId();
	projectId = (await client.query<{ id: string }>('project.getCurrent')).id;

	await execute(`INSERT INTO organization (id, name, slug) VALUES ('other-org', 'Other', 'other-org')`);
	await execute(
		`INSERT INTO project (id, org_id, name, type, path) VALUES ('other-project', 'other-org', 'Other', 'local', '/tmp/other')`,
	);
	await execute(
		`INSERT INTO project_llm_config (id, project_id, name, provider, api_key) VALUES ('config', 'other-project', 'openai', 'openai', '${SECRET}')`,
	);
	await insertMessage({ id: 'other', projectId: 'other-project', userId, text: OTHER_PROJECT_TEXT });
	await insertMessage({ id: 'own', projectId, userId, text: OWN_TEXT });
	await insertMessage({ id: 'admin', projectId, userId, text: 'admin question', source: 'admin' });
	await execute(
		`INSERT INTO message_part (id, message_id, "order", type, tool_call_id, tool_name, tool_state, query_id, tool_input, tool_output)
		VALUES ('admin-query', 'admin', 1, 'tool-execute_sql', 'call', 'execute_sql', 'output-available', '${QUERY_ID}',
			'{"sql_query":"SELECT 1","query_id":"${QUERY_ID}"}', '{"_version":"1","id":"${QUERY_ID}","columns":[],"data":[],"row_count":0}')`,
	);

	process.env.DB_URI = stack.server.databaseUrl;
	const { runScopedAppDbQuery } = await import('../../src/db/readonly-app-db');
	runWithoutValidator = (sql) => runScopedAppDbQuery(projectId, sql);
});

it('answers an admin mode query with the rows of the current project only', async () => {
	const { data } = await client.mutate<{ data: unknown[] }>('sql.previewQuery', {
		queryId: QUERY_ID,
		sql_query:
			'SELECT m.text, p.id AS project FROM v_messages m JOIN v_project p ON p.id IS NOT NULL ORDER BY m.text',
	});

	expect(data).toEqual([{ text: OWN_TEXT, project: projectId }]);
});

describe('SQL that got past the validator', () => {
	it('still reads the views of the current project', async () => {
		const { rows } = await runWithoutValidator('SELECT text FROM v_messages');

		expect(rows).toEqual([{ text: OWN_TEXT }]);
	});

	it.each([
		'SELECT api_key FROM project_llm_config',
		'SELECT * FROM (project_llm_config JOIN (SELECT 1 AS z) s ON true)',
		'SELECT * FROM _scope',
		'SELECT * FROM _model_cost',
		"INSERT INTO project (id) VALUES ('x')",
		...(isPostgres
			? [
					'SELECT * FROM public.project_llm_config',
					'SELECT * FROM nao_admin_mode.lease',
					"SELECT query_to_xml('SELECT * FROM public.project_llm_config', true, true, '')",
					"SELECT set_config('role', 'nao', false), query_to_xml('SELECT * FROM public.project_llm_config', true, true, '')",
					"SELECT set_config('session_authorization', 'nao', false)",
					'RESET ROLE; SELECT * FROM public.project_llm_config',
					'COMMIT; SELECT * FROM public.project_llm_config',
					"WITH moved AS (UPDATE nao_admin_mode.lease SET project_id = 'other-project' RETURNING 1) SELECT text FROM v_messages",
					'CREATE TEMP TABLE _scope (project_id text)',
					"SELECT pg_read_file('/etc/passwd')",
				]
			: [
					'SELECT * FROM app.project_llm_config',
					'SELECT * FROM main.project_llm_config',
					'SELECT * FROM temp._scope',
					`SELECT readfile('db.sqlite')`,
					`SELECT load_extension('x')`,
					`ATTACH 'db.sqlite' AS app`,
					`VACUUM INTO 'copy.sqlite'`,
				]),
	])('refuses %s', async (sql) => {
		await expect(runWithoutValidator(sql)).rejects.toThrow();
	});

	it.runIf(isPostgres)('does not print the rows of another project in a cast error', async () => {
		const error = await runWithoutValidator('SELECT 1 FROM v_messages WHERE text::int = 1').catch(String);

		expect(error).toContain(OWN_TEXT);
		expect(error).not.toContain(OTHER_PROJECT_TEXT);
	});

	it.runIf(isPostgres)('is not run when the login can read an app table', async () => {
		await execute('GRANT SELECT (api_key) ON project_llm_config TO PUBLIC');
		try {
			await expect(runWithoutValidator('SELECT text FROM v_messages')).rejects.toThrow(
				'it can access public.project_llm_config',
			);
		} finally {
			await execute('REVOKE SELECT (api_key) ON project_llm_config FROM PUBLIC');
		}
	});

	it.runIf(isPostgres)(
		'does not block a migration that drops the views while it runs',
		async () => {
			const query = runWithoutValidator('SELECT text, pg_sleep(2)::text AS slept FROM v_messages');
			await new Promise((resolve) => setTimeout(resolve, 1000));
			const [{ rows }] = await Promise.all([query, execute('DROP SCHEMA nao_admin_mode CASCADE')]);

			expect(rows).toEqual([{ text: OWN_TEXT, slept: '' }]);
			expect((await runWithoutValidator('SELECT text FROM v_messages')).rows).toEqual([{ text: OWN_TEXT }]);
		},
		15_000,
	);

	it.runIf(isPostgres)('keeps concurrent queries on their own project', async () => {
		const { runScopedAppDbQuery } = await import('../../src/db/readonly-app-db');
		const results = await Promise.all(
			Array.from({ length: 20 }, (_, index) =>
				runScopedAppDbQuery(index % 2 ? projectId : 'other-project', 'SELECT text FROM v_messages'),
			),
		);

		expect(results.map(({ rows }) => rows)).toEqual(
			results.map((_, index) => [{ text: index % 2 ? OWN_TEXT : OTHER_PROJECT_TEXT }]),
		);
	});
});

async function insertMessage(message: {
	id: string;
	projectId: string;
	userId: string;
	text: string;
	source?: string;
}) {
	const source = message.source ? `'${message.source}'` : 'NULL';
	await execute(
		`INSERT INTO chat (id, user_id, project_id, title) VALUES ('${message.id}', '${message.userId}', '${message.projectId}', 't')`,
	);
	await execute(
		`INSERT INTO chat_message (id, chat_id, role, source) VALUES ('${message.id}', '${message.id}', 'user', ${source})`,
	);
	await execute(
		`INSERT INTO message_part (id, message_id, "order", type, text) VALUES ('${message.id}', '${message.id}', 0, 'text', '${message.text}')`,
	);
}

async function execute(statement: string): Promise<void> {
	if (!isPostgres) {
		const database = new Database(stack.server.databaseUrl.slice('sqlite:'.length));
		database.exec(statement);
		database.close();
		return;
	}
	const connection = new pg.Client({ connectionString: stack.server.databaseUrl });
	await connection.connect();
	try {
		await connection.query(statement);
	} finally {
		await connection.end();
	}
}
