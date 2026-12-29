import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

import { expect, it } from 'vitest';

import { APP_DIR, createPostgresDatabase, E2eClient, startE2eServer } from '../helpers/e2e-server';
import { startFakeLlmServer } from '../helpers/fake-llm-server';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const OLD = 'old-secret-old-secret-old-secret-1234';
const NEW = 'new-secret-new-secret-new-secret-5678';
const ROTATING = { BETTER_AUTH_SECRET: OLD, BETTER_AUTH_SECRETS: `2:${NEW},1:${OLD}` };
const ROTATED = { BETTER_AUTH_SECRET: NEW, BETTER_AUTH_SECRETS: `2:${NEW}` };
const admin = { email: 'admin@e2e.test', password: 'admin-password-1234', name: 'Admin' };

const createFolder = useTemporaryFolders();

it('keeps two-factor secrets, MCP signing keys and the sidecar working through a rotation', async () => {
	const folder = createFolder('nao-e2e-rotation-');
	const postgres = process.env.E2E_POSTGRES_URL
		? await createPostgresDatabase(process.env.E2E_POSTGRES_URL)
		: undefined;
	const databaseUrl = postgres?.url ?? `sqlite:${path.join(folder, 'db.sqlite')}`;

	try {
		const before = await withServer(databaseUrl, { BETTER_AUTH_SECRET: OLD }, async (client) => {
			await client.signUp(admin);
			await post(client, '/api/auth/two-factor/enable', { password: admin.password });
			return readSecrets(client);
		});

		const during = await withServer(databaseUrl, ROTATING, async (client) => {
			await client.signIn(admin);
			return readSecrets(client);
		});
		expect(during).toEqual(before);

		const command = reencryptSecrets(folder, databaseUrl, ROTATING);
		expect(command.stdout).toContain('Re-encrypted 3 stored secrets');
		expect(command.status).toBe(0);

		await withServer(databaseUrl, ROTATED, async (client) => {
			await client.signIn(admin);
			expect(await readSecrets(client)).toEqual(before);

			expect(reencryptSecrets(folder, databaseUrl, ROTATED, '--replace-signing-keys').status).toBe(0);
			const { signingKey, ...others } = await readSecrets(client);
			expect(signingKey).not.toBe(before.signingKey);
			expect(before).toMatchObject(others);
		});
	} finally {
		await postgres?.drop();
	}
}, 180_000);

async function withServer<Result>(
	databaseUrl: string,
	env: Record<string, string>,
	use: (client: E2eClient) => Promise<Result>,
): Promise<Result> {
	const llm = await startFakeLlmServer();
	const server = await startE2eServer({ llmBaseUrl: llm.baseUrl, databaseUrl, env });
	try {
		return await use(new E2eClient(server.baseUrl));
	} finally {
		await server.stop();
		await llm.close();
	}
}

async function readSecrets(client: E2eClient) {
	const { totpURI } = await post(client, '/api/auth/two-factor/get-totp-uri', { password: admin.password });
	const { token } = (await (await client.request('/api/auth/token')).json()) as { token: string };
	const [header] = token.split('.');
	const answer = await client.ask({ text: 'How many orders per status?' });
	const { row_count } = answer.toolOutputs.get('execute_sql') as { row_count: number };
	expect(row_count).toBe(5);
	return { totpURI, signingKey: JSON.parse(Buffer.from(header, 'base64url').toString()).kid as string, row_count };
}

async function post(client: E2eClient, pathname: string, body: unknown): Promise<Record<string, unknown>> {
	const response = await client.request(pathname, { method: 'POST', body: JSON.stringify(body) });
	expect(response.status).toBe(200);
	return (await response.json()) as Record<string, unknown>;
}

function reencryptSecrets(folder: string, databaseUrl: string, env: Record<string, string>, ...options: string[]) {
	const cwd = path.join(folder, 'run', 'server');
	fs.mkdirSync(cwd, { recursive: true });
	return spawnSync('bun', [path.join(APP_DIR, 'apps/backend/src/cli.ts'), 'reencrypt-secrets', ...options], {
		cwd,
		encoding: 'utf8',
		env: { PATH: process.env.PATH, HOME: process.env.HOME, DB_URI: databaseUrl, ...env },
	});
}
