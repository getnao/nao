import { type ChildProcess, spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import Database from 'better-sqlite3';
import { exportSPKI, generateKeyPair, SignJWT } from 'jose';
import pg from 'pg';
import superjson, { type SuperJSONResult } from 'superjson';
import { afterAll, afterEach, beforeAll } from 'vitest';

import { type FakeLlmServer, startFakeLlmServer } from './fake-llm-server';
import { type FakeSmtpServer, startFakeSmtpServer } from './fake-smtp-server';

/** The checkout whose app runs: this one, or the one `e2e:prove` points it at to run the tests on a base branch. */
export const APP_DIR = process.env.E2E_APP_DIR ?? fileURLToPath(new URL('../../../..', import.meta.url));
const BACKEND_DIR = path.join(APP_DIR, 'apps', 'backend');
const CLI_DIR = path.join(APP_DIR, 'cli');
const EXAMPLE_DIR = path.join(APP_DIR, 'example');
const BOOT_TIMEOUT_MS = 90_000;

export const E2E_MODEL_ID = 'e2e-model';
export const E2E_DATABASE_ID = 'duckdb-jaffle-shop';

export interface E2eServer {
	baseUrl: string;
	databaseUrl: string;
	logs(): string;
	stop(): Promise<void>;
}

export interface E2eServerOptions {
	llmBaseUrl: string;
	/** Models offered next to the default `e2e-model`, all answered by the fake LLM. */
	extraModelIds?: string[];
	/** A Postgres URL to boot on instead of a fresh SQLite file. */
	databaseUrl?: string;
	env?: Record<string, string>;
}

export interface E2eStack {
	llm: FakeLlmServer;
	/** Every email the server sent, when the stack was started with `mail: true`. */
	mail: FakeSmtpServer;
	server: E2eServer;
	client(): E2eClient;
}

/**
 * Starts a fake LLM and a server for the file, on a fresh SQLite file, or on a fresh database of the Postgres server
 * named by `E2E_POSTGRES_URL` when it is set. With `mail`, the server sends its emails to a fake SMTP server. With
 * `license`, it runs with an Enterprise license granting every feature.
 */
export function useE2eStack(
	options: { env?: Record<string, string>; mail?: boolean; license?: boolean; extraModelIds?: string[] } = {},
): E2eStack {
	const stack = { client: () => new E2eClient(stack.server.baseUrl) } as E2eStack;
	let postgres: Awaited<ReturnType<typeof createPostgresDatabase>> | undefined;

	beforeAll(async () => {
		const postgresServerUrl = process.env.E2E_POSTGRES_URL;
		postgres = postgresServerUrl ? await createPostgresDatabase(postgresServerUrl) : undefined;
		stack.llm = await startFakeLlmServer();
		if (options.mail) {
			stack.mail = await startFakeSmtpServer();
		}
		stack.server = await startE2eServer({
			llmBaseUrl: stack.llm.baseUrl,
			extraModelIds: options.extraModelIds,
			databaseUrl: postgres?.url,
			env: {
				...(stack.mail && smtpEnv(stack.mail.port)),
				...(options.license && (await enterpriseLicenseEnv())),
				...options.env,
			},
		});
	});

	afterEach(() => {
		stack.llm?.releaseHold();
	});

	afterAll(async () => {
		await stack.server?.stop();
		await stack.llm?.close();
		await stack.mail?.close();
		await postgres?.drop();
	});

	return stack;
}

/**
 * Boots the real server the way `nao-chat-server serve` runs in production: migrations from the migration files,
 * the FastAPI sidecar, and a project copied from `example/` whose LLM is the given OpenAI-compatible endpoint.
 */
export async function startE2eServer(options: E2eServerOptions): Promise<E2eServer> {
	const root = fs.mkdtempSync(path.join(os.tmpdir(), 'nao-e2e-'));
	const projectPath = createProject(root, options.llmBaseUrl, options.extraModelIds ?? []);
	const [port, fastapiPort] = await Promise.all([findFreePort(), findFreePort()]);
	const baseUrl = `http://127.0.0.1:${port}`;
	const databaseUrl = options.databaseUrl ?? `sqlite:${path.join(root, 'db.sqlite')}`;
	const env = {
		...inheritedEnv(),
		MODE: 'test',
		NAO_MODE: 'self-hosted',
		DB_URI: databaseUrl,
		BETTER_AUTH_SECRET: crypto.randomBytes(32).toString('base64'),
		BETTER_AUTH_URL: baseUrl,
		FASTAPI_PORT: String(fastapiPort),
		NAO_DEFAULT_PROJECT_PATH: projectPath,
		POSTHOG_DISABLED: 'true',
		...options.env,
	};

	const output: string[] = [];
	const sidecar = spawnLogged('uv', ['run', '--project', CLI_DIR, path.join(BACKEND_DIR, 'fastapi', 'main.py')], {
		cwd: CLI_DIR,
		env: { ...env, PORT: String(fastapiPort), PYTHON_DOTENV_DISABLED: '1' },
		output,
	});
	const server = spawnLogged(
		'bun',
		[path.join(BACKEND_DIR, 'src', 'cli.ts'), 'serve', '--port', String(port), '--host', '127.0.0.1'],
		{ cwd: serverWorkingDirectory(root), env, output },
	);

	const stop = async () => {
		await Promise.all([terminate(server), terminate(sidecar)]);
		fs.rmSync(root, { recursive: true, force: true });
	};

	try {
		await Promise.all([
			waitForHealth(`${baseUrl}/api/health`, server, output),
			waitForHealth(`http://127.0.0.1:${fastapiPort}/health`, sidecar, output),
		]);
	} catch (error) {
		await stop();
		throw error;
	}

	return { baseUrl, databaseUrl, logs: () => output.join(''), stop };
}

/** A new empty database on the Postgres server of `E2E_POSTGRES_URL`, dropped by `drop`. */
export async function createPostgresDatabase(serverUrl: string): Promise<{ url: string; drop(): Promise<void> }> {
	const name = `nao_e2e_${crypto.randomUUID().replaceAll('-', '')}`;
	await runOnPostgres(serverUrl, `CREATE DATABASE ${name}`);
	const url = new URL(serverUrl);
	url.pathname = `/${name}`;
	return {
		url: url.toString(),
		drop: () => runOnPostgres(serverUrl, `DROP DATABASE IF EXISTS ${name} WITH (FORCE)`),
	};
}

function smtpEnv(port: number): Record<string, string> {
	return {
		SMTP_HOST: '127.0.0.1',
		SMTP_PORT: String(port),
		SMTP_MAIL_FROM: 'nao@e2e.test',
		SMTP_PASSWORD: 'e2e',
	};
}

/** An offline license, so the server never calls the license server, signed by a key the server is told to trust. */
async function enterpriseLicenseEnv(): Promise<Record<string, string>> {
	const { privateKey, publicKey } = await generateKeyPair('EdDSA', { crv: 'Ed25519' });
	const now = Math.floor(Date.now() / 1000);
	const token = await new SignJWT({ subscriptionId: 'e2e', companyName: 'E2E', isOffline: true, features: ['*'] })
		.setProtectedHeader({ alg: 'EdDSA' })
		.setIssuer('getnao')
		.setIssuedAt(now)
		.setExpirationTime(now + 24 * 60 * 60)
		.sign(privateKey);
	return { NAO_LICENSE: token, NAO_LICENSE_PUBLIC_KEY: await exportSPKI(publicKey) };
}

/** What someone holding a copy of the server's database reads in it. */
export async function readDatabase<T>(databaseUrl: string, query: string): Promise<T[]> {
	if (!databaseUrl.startsWith('sqlite:')) {
		return runOnPostgres<T>(databaseUrl, query);
	}
	const database = new Database(databaseUrl.slice('sqlite:'.length), { readonly: true });
	try {
		return database.prepare(query).all() as T[];
	} finally {
		database.close();
	}
}

async function runOnPostgres<T>(serverUrl: string, statement: string): Promise<T[]> {
	const client = new pg.Client({ connectionString: serverUrl });
	await client.connect();
	try {
		return (await client.query(statement)).rows as T[];
	} finally {
		await client.end();
	}
}

/** A browser-like client: it keeps the session cookie and speaks tRPC and the agent's SSE stream. */
export class E2eClient {
	private cookies = new Map<string, string>();

	constructor(private readonly baseUrl: string) {}

	async signUp(user: { email: string; password: string; name: string }): Promise<Response> {
		return this.request('/api/auth/sign-up/email', { method: 'POST', body: JSON.stringify(user) });
	}

	async signIn(user: { email: string; password: string }): Promise<Response> {
		return this.request('/api/auth/sign-in/email', { method: 'POST', body: JSON.stringify(user) });
	}

	/**
	 * Adds a member to the organization as its admin and signs them in. The member replaces the temporary password
	 * with `MEMBER_PASSWORD`, so the app skips its change-your-password screen, and gets `role` when set.
	 */
	async addMember(email: string, role?: OrgRole): Promise<E2eMember> {
		const [outcome] = await this.mutate<{ status: string; password?: string }[]>('organization.addMember', {
			members: [{ email, name: email.split('@')[0] }],
		});
		if (outcome.status !== 'added' || !outcome.password) {
			throw new Error(`Could not add ${email}: ${JSON.stringify(outcome)}`);
		}
		const member = { email, password: MEMBER_PASSWORD, client: new E2eClient(this.baseUrl) };
		const signIn = await member.client.signIn({ email, password: outcome.password });
		if (!signIn.ok) {
			throw new Error(`${email} could not sign in: ${signIn.status}`);
		}
		await member.client.mutate('account.modifyPassword', {
			newPassword: MEMBER_PASSWORD,
			confirmPassword: MEMBER_PASSWORD,
		});
		if (role) {
			await this.mutate('organization.modifyMember', { userId: await member.client.userId(), newRole: role });
		}
		return member;
	}

	async userId(): Promise<string> {
		const session = (await (await this.request('/api/auth/get-session')).json()) as { user: { id: string } };
		return session.user.id;
	}

	async query<T>(procedure: string, input?: unknown): Promise<T> {
		const search =
			input === undefined ? '' : `?input=${encodeURIComponent(JSON.stringify(superjson.serialize(input)))}`;
		return readTrpc<T>(await this.request(`/api/trpc/${procedure}${search}`));
	}

	async mutate<T>(procedure: string, input?: unknown): Promise<T> {
		return readTrpc<T>(
			await this.request(`/api/trpc/${procedure}`, {
				method: 'POST',
				body: JSON.stringify(superjson.serialize(input)),
			}),
		);
	}

	/** Sends a chat message and reads the whole answer stream. */
	async ask(body: { text: string; chatId?: string }): Promise<AgentStream> {
		const response = await this.request('/api/agent', {
			method: 'POST',
			body: JSON.stringify({ message: { text: body.text }, chatId: body.chatId }),
		});
		if (!response.ok) {
			throw new Error(`Agent request failed with ${response.status}: ${await response.text()}`);
		}
		return parseAgentStream(await response.text());
	}

	async request(pathname: string, init: RequestInit = {}): Promise<Response> {
		const response = await fetch(`${this.baseUrl}${pathname}`, {
			...init,
			headers: {
				'content-type': 'application/json',
				origin: this.baseUrl,
				cookie: [...this.cookies].map(([name, value]) => `${name}=${value}`).join('; '),
				...init.headers,
			},
		});
		for (const cookie of response.headers.getSetCookie()) {
			const [pair] = cookie.split(';');
			const separator = pair.indexOf('=');
			this.cookies.set(pair.slice(0, separator), pair.slice(separator + 1));
		}
		return response;
	}
}

export type OrgRole = 'admin' | 'user' | 'viewer';

export const MEMBER_PASSWORD = 'Member-password-1234!';

export interface E2eMember {
	email: string;
	password: string;
	client: E2eClient;
}

export interface AgentStreamPart {
	type: string;
	[key: string]: unknown;
}

export interface AgentStream {
	chatId: string;
	parts: AgentStreamPart[];
	text: string;
	toolOutputs: Map<string, unknown>;
}

function parseAgentStream(body: string): AgentStream {
	const parts = body
		.split('\n')
		.filter((line) => line.startsWith('data: ') && line !== 'data: [DONE]')
		.map((line) => JSON.parse(line.slice('data: '.length)) as AgentStreamPart);
	const toolNames = new Map(
		parts.filter((part) => part.type === 'tool-input-available').map((part) => [part.toolCallId, part.toolName]),
	);
	const newChat = parts.find((part) => part.type === 'data-newChat')?.data as { id: string } | undefined;
	return {
		chatId: newChat?.id ?? '',
		parts,
		text: parts
			.filter((part) => part.type === 'text-delta')
			.map((part) => part.delta)
			.join(''),
		toolOutputs: new Map(
			parts
				.filter((part) => part.type === 'tool-output-available')
				.map((part) => [String(toolNames.get(part.toolCallId)), part.output]),
		),
	};
}

async function readTrpc<T>(response: Response): Promise<T> {
	const payload = (await response.json()) as { result?: { data: SuperJSONResult }; error?: unknown };
	if (!payload.result) {
		throw new TrpcError(response.status, payload.error);
	}
	return superjson.deserialize<T>(payload.result.data);
}

export class TrpcError extends Error {
	constructor(
		readonly status: number,
		readonly body: unknown,
	) {
		super(`tRPC call failed with ${status}: ${JSON.stringify(body)}`);
	}
}

function createProject(root: string, llmBaseUrl: string, extraModelIds: string[]): string {
	const projectPath = path.join(root, 'project');
	fs.cpSync(EXAMPLE_DIR, projectPath, {
		recursive: true,
		filter: (source) => !source.includes(`${path.sep}repos${path.sep}`) && !source.endsWith('.wal'),
	});
	fs.writeFileSync(
		path.join(projectPath, 'nao_config.yaml'),
		[
			'project_name: e2e',
			'databases:',
			`- name: ${E2E_DATABASE_ID}`,
			'  type: duckdb',
			'  path: ./jaffle_shop.duckdb',
			'llm:',
			'  providers:',
			'  - provider: openai-compatible',
			`    base_url: ${llmBaseUrl}`,
			'    models:',
			`    - id: ${E2E_MODEL_ID}`,
			'      default: true',
			...extraModelIds.map((modelId) => `    - id: ${modelId}`),
			'',
		].join('\n'),
	);
	return projectPath;
}

/** Two levels below the temporary root, so the server's `../../.env` lookup finds no developer `.env`. */
function serverWorkingDirectory(root: string): string {
	const directory = path.join(root, 'run', 'server');
	fs.mkdirSync(directory, { recursive: true });
	return directory;
}

const INHERITED_ENV_VARS = ['PATH', 'HOME', 'TMPDIR', 'LANG', 'UV_CACHE_DIR', 'XDG_CACHE_HOME'];

/** Only what the processes need to run, so a developer's LLM keys or database URL never reach the server. */
function inheritedEnv(): Record<string, string> {
	return Object.fromEntries(
		INHERITED_ENV_VARS.flatMap((name) => (process.env[name] ? [[name, process.env[name]]] : [])),
	);
}

function spawnLogged(
	command: string,
	args: string[],
	options: { cwd: string; env: Record<string, string>; output: string[] },
): ChildProcess {
	const child = spawn(command, args, { cwd: options.cwd, env: options.env, stdio: ['ignore', 'pipe', 'pipe'] });
	child.stdout?.on('data', (chunk: Buffer) => options.output.push(chunk.toString()));
	child.stderr?.on('data', (chunk: Buffer) => options.output.push(chunk.toString()));
	return child;
}

async function waitForHealth(url: string, child: ChildProcess, output: string[]): Promise<void> {
	const deadline = Date.now() + BOOT_TIMEOUT_MS;
	while (Date.now() < deadline) {
		if (child.exitCode !== null) {
			throw new Error(`Process exited with ${child.exitCode} before ${url} was up:\n${output.join('')}`);
		}
		const healthy = await fetch(url)
			.then((response) => response.ok)
			.catch(() => false);
		if (healthy) {
			return;
		}
		await new Promise((resolve) => setTimeout(resolve, 250));
	}
	throw new Error(`${url} was not up after ${BOOT_TIMEOUT_MS} ms:\n${output.join('')}`);
}

function terminate(child: ChildProcess): Promise<void> {
	if (child.exitCode !== null) {
		return Promise.resolve();
	}
	return new Promise((resolve) => {
		const timeout = setTimeout(() => child.kill('SIGKILL'), 5_000);
		child.once('exit', () => {
			clearTimeout(timeout);
			resolve();
		});
		child.kill('SIGTERM');
	});
}

function findFreePort(): Promise<number> {
	return new Promise((resolve, reject) => {
		const server = net.createServer();
		server.once('error', reject);
		server.listen(0, '127.0.0.1', () => {
			const { port } = server.address() as net.AddressInfo;
			server.close(() => resolve(port));
		});
	});
}
