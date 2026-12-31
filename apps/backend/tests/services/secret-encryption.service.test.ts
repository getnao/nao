import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/utils/logger', () => import('../helpers/logger-mock'));
vi.mock('google-auth-library', () => ({
	GoogleAuth: class {
		getAccessToken = async () => 'google-token';
	},
}));

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { env } from '../../src/env';
import { getEnvVars } from '../../src/queries/project.queries';
import { getProjectLlmConfigs } from '../../src/queries/project-llm-config.queries';
import { getProjectSlackConfig } from '../../src/queries/project-slack-config.queries';
import { listSecretCells, replaceSecretCell, SECRET_SOURCES } from '../../src/queries/stored-secret.queries';
import { getGithubToken } from '../../src/queries/user.queries';
import { encryptStoredSecrets } from '../../src/services/secret-encryption.service';
import { KMS_SEALED_PREFIX, LOCAL_SEALED_PREFIX, type StoredSecret } from '../../src/types/stored-secret';
import { encryptSecret } from '../../src/utils/encryption';
import { openCredential, sealCredential } from '../../src/utils/secret-vault';
import { createFakeKms, FAKE_KMS_KEY_RING } from '../helpers/fake-kms';

const PROJECT_ID = 'project-1';
const USER_ID = 'user-1';
const SAVED_AT = new Date('2026-01-02T03:04:05.000Z');
const plain = (value: string) => value as unknown as StoredSecret;

describe('encryptStoredSecrets', () => {
	const originalEnv = { ...env };

	beforeEach(async () => {
		Object.assign(env, {
			NAO_ENCRYPTION_KMS_KEY_RING: undefined,
			NAO_ENCRYPTION_KEY: 'master-key-'.padEnd(40, 'k'),
		});
		await db.delete(s.projectLlmConfig);
		await db.delete(s.projectWarehouseCredentials);
		await db.delete(s.mcpUserToken);
		await db.delete(s.project);
		await db.delete(s.user);
		await seedSecretsSavedBeforeEncryption();
	});

	afterAll(() => {
		vi.unstubAllGlobals();
		Object.assign(env, originalEnv);
		db.$client.close();
	});

	it('leaves no secret readable in the database, and nao still reads them all', async () => {
		await encryptStoredSecrets();

		const content = JSON.stringify([
			await db.select().from(s.project),
			await db.select().from(s.projectLlmConfig),
			await db.select().from(s.user),
		]);
		expect(content).not.toMatch(/plain-/);
		expect(content).toContain('slack-model');
		expect(await getEnvVars(PROJECT_ID)).toEqual({ TOKEN: 'plain-env', EMPTY: '' });
		expect(await getProjectSlackConfig(PROJECT_ID)).toMatchObject({ botToken: 'plain-bot' });
		expect((await getProjectLlmConfigs(PROJECT_ID))[0]).toMatchObject({
			apiKey: 'plain-llm',
			credentials: { region: 'plain-region' },
		});
		expect(await getGithubToken(USER_ID)).toBe('plain-github');
	});

	it('moves credentials encrypted with the app secret under the master key', async () => {
		await encryptStoredSecrets();

		const [stored] = await db.select().from(s.projectWarehouseCredentials);
		expect(stored.encryptedCredentials).toMatch(/^nao-sealed:local:v1:/);
		expect(await openCredential({ projectId: PROJECT_ID }, stored.encryptedCredentials)).toBe('warehouse-password');
	});

	it('encrypts everything again when the master key changes, so the old one can go', async () => {
		await db.insert(s.mcpUserToken).values({
			userId: USER_ID,
			projectId: PROJECT_ID,
			serverName: 'linear',
			refreshToken: await sealCredential({ userId: USER_ID }, 'mcp-refresh'),
		});
		await encryptStoredSecrets();
		env.NAO_ENCRYPTION_PREVIOUS_KEY = env.NAO_ENCRYPTION_KEY;
		env.NAO_ENCRYPTION_KEY = 'newer-key-'.padEnd(40, 'n');
		await encryptStoredSecrets();
		env.NAO_ENCRYPTION_PREVIOUS_KEY = undefined;

		const [stored] = await db.select().from(s.projectWarehouseCredentials);
		const [mcpToken] = await db.select().from(s.mcpUserToken);
		expect(await openCredential({ userId: USER_ID }, mcpToken.refreshToken!)).toBe('mcp-refresh');
		expect(await openCredential({ projectId: PROJECT_ID }, stored.encryptedCredentials)).toBe('warehouse-password');
		expect(await getEnvVars(PROJECT_ID)).toEqual({ TOKEN: 'plain-env', EMPTY: '' });
		expect(await getGithubToken(USER_ID)).toBe('plain-github');
	});

	it('moves everything to Cloud KMS when it is turned on later', async () => {
		await encryptStoredSecrets();
		vi.stubGlobal('fetch', createFakeKms().fetch);
		env.NAO_ENCRYPTION_KMS_KEY_RING = FAKE_KMS_KEY_RING;
		await encryptStoredSecrets();
		env.NAO_ENCRYPTION_KEY = undefined;

		const [stored] = await db.select().from(s.projectWarehouseCredentials);
		expect(stored.encryptedCredentials.startsWith(KMS_SEALED_PREFIX)).toBe(true);
		expect(await openCredential({ projectId: PROJECT_ID }, stored.encryptedCredentials)).toBe('warehouse-password');
		expect(await getEnvVars(PROJECT_ID)).toEqual({ TOKEN: 'plain-env', EMPTY: '' });
		expect(await getGithubToken(USER_ID)).toBe('plain-github');
	});

	it('does not look like an edit, and has nothing left to do the second time', async () => {
		await encryptStoredSecrets();
		const [encrypted] = await db.select().from(s.project);
		await encryptStoredSecrets();

		expect(encrypted.updatedAt).toEqual(SAVED_AT);
		expect(await db.select().from(s.project)).toEqual([encrypted]);
	});

	it('keeps a value saved while it was being encrypted', async () => {
		const source = SECRET_SOURCES.find(({ name }) => name === 'project.envVars')!;
		const [cell] = await listSecretCells(source, LOCAL_SEALED_PREFIX);
		await db.update(s.project).set({ envVars: { TOKEN: plain('newer') } });

		expect(await replaceSecretCell(cell, { TOKEN: 'stale' })).toBe(false);
		expect(await getEnvVars(PROJECT_ID)).toEqual({ TOKEN: 'newer' });
	});

	it('skips a value it cannot read and encrypts the others', async () => {
		await db
			.update(s.projectWarehouseCredentials)
			.set({ encryptedCredentials: 'broken' })
			.where(eq(s.projectWarehouseCredentials.projectId, PROJECT_ID));

		await encryptStoredSecrets();

		expect((await db.select().from(s.projectWarehouseCredentials))[0].encryptedCredentials).toBe('broken');
		expect(JSON.stringify(await db.select().from(s.user))).not.toContain('plain-github');
	});

	it('changes nothing without a master key', async () => {
		env.NAO_ENCRYPTION_KEY = undefined;

		await encryptStoredSecrets();

		expect((await db.select().from(s.user))[0].githubAccessToken).toBe('plain-github');
	});

	it.each(SECRET_SOURCES.map((source) => [source.name, source] as const))('can read %s', async (_name, source) => {
		await expect(listSecretCells(source, LOCAL_SEALED_PREFIX)).resolves.toBeInstanceOf(Array);
	});
});

async function seedSecretsSavedBeforeEncryption() {
	await db.insert(s.user).values({
		id: USER_ID,
		name: 'Alice',
		email: 'alice@example.com',
		githubAccessToken: plain('plain-github'),
	});
	await db.insert(s.project).values({
		id: PROJECT_ID,
		name: 'Project',
		type: 'local',
		path: '/tmp/secret-encryption',
		updatedAt: SAVED_AT,
		envVars: { TOKEN: plain('plain-env'), EMPTY: plain('') },
		slackSettings: {
			slackBotToken: plain('plain-bot'),
			slackSigningSecret: plain('plain-signing'),
			slackTransportMode: 'webhook',
			slackAppToken: plain(''),
			slackllmProvider: 'openai',
			slackllmModelId: 'slack-model',
		},
	});
	await db.insert(s.projectLlmConfig).values({
		projectId: PROJECT_ID,
		name: 'Bedrock',
		provider: 'bedrock',
		apiKey: plain('plain-llm'),
		credentials: { region: plain('plain-region') },
	});
	await db.insert(s.projectWarehouseCredentials).values({
		projectId: PROJECT_ID,
		connectionName: 'warehouse',
		provider: 'snowflake',
		encryptedCredentials: encryptSecret('warehouse-password'),
	});
}
