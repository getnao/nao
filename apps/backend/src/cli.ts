#!/usr/bin/env bun
/**
 * nao-chat-server CLI
 *
 * Usage:
 *   nao-chat-server migrate
 *   nao-chat-server serve [--port <port>] [--host <host>]
 *   nao-chat-server reencrypt-secrets [--replace-signing-keys]
 *   nao-chat-server render-rules < RULES.md
 *   nao-chat-server (defaults to serve)
 */

import { renderConditionalGroupBlocks } from '@nao/shared/rules-template';
import crypto from 'crypto';
import fs from 'fs';
import path from 'path';

import type { NormalizedUserGroupsConfig } from './services/groups-config.service';

const SECRET_FILE_NAME = '.nao-secret';

interface BuildInfo {
	commit: string;
	commitShort: string;
	buildTime: string;
}

function getExecutableDir(): string {
	// When compiled with bun build --compile, Bun.main points to the embedded
	// filesystem (Unix: /$bunfs/..., Windows: B:/~BUN/...) and process.execPath
	// points to the actual binary on disk. When running as script, Bun.main
	// points to the .ts file being executed.
	const isCompiled = /(\$bunfs|~BUN)/.test(Bun.main);

	if (isCompiled) {
		// Use the actual binary location on disk
		return path.dirname(process.execPath);
	}

	// Running as script from src/cli.ts - migrations are in parent directory
	const scriptDir = path.dirname(Bun.main);
	return path.dirname(scriptDir); // Go up from src/ to apps/backend/
}

function getBuildInfo(): BuildInfo | null {
	try {
		const buildInfoPath = path.join(getExecutableDir(), 'build-info.json');
		if (fs.existsSync(buildInfoPath)) {
			const content = fs.readFileSync(buildInfoPath, 'utf-8');
			return JSON.parse(content) as BuildInfo;
		}
	} catch {
		// Ignore errors reading build info
	}
	return null;
}

function getSecretFilePath(): string {
	return path.join(getExecutableDir(), SECRET_FILE_NAME);
}

function generateSecret(): string {
	return crypto.randomBytes(32).toString('base64');
}

function ensureAuthSecret(): void {
	// If already set via environment, nothing to do
	if (process.env.BETTER_AUTH_SECRET) {
		return;
	}

	const secretPath = getSecretFilePath();

	// Try to load existing secret from file
	if (fs.existsSync(secretPath)) {
		try {
			const secret = fs.readFileSync(secretPath, 'utf-8').trim();
			if (secret) {
				process.env.BETTER_AUTH_SECRET = secret;
				console.log(`✓ Loaded auth secret from ${secretPath}`);
				return;
			}
		} catch {
			// Fall through to generate new secret
		}
	}

	// Generate and save new secret
	const newSecret = generateSecret();
	try {
		fs.writeFileSync(secretPath, newSecret, { mode: 0o600 }); // Restrictive permissions
		process.env.BETTER_AUTH_SECRET = newSecret;
		console.log(`✓ Generated new auth secret and saved to ${secretPath}`);
	} catch (err) {
		// If we can't write the file, still set the env var for this session
		// but warn the user that sessions won't persist
		process.env.BETTER_AUTH_SECRET = newSecret;
		console.warn(`⚠ Could not save auth secret to ${secretPath}: ${err}`);
		console.warn('  Sessions will not persist across restarts');
	}
}

function printHelp(): void {
	console.log(`
nao-chat-server - nao Chat Server

USAGE:
    nao-chat-server <command> [options]

COMMANDS:
    serve           Run migrations and start the chat server (default)
    migrate         Run database migrations only
    reset-password  Reset a user's password directly in the local database
    reencrypt-secrets
                    Move stored secrets to the current BETTER_AUTH_SECRETS version
    groups          Lint or format groups.yaml
    render-rules    Print the RULES.md read from stdin as a user in no group sees it

OPTIONS:
    -h, --help  Show this help message

SERVE OPTIONS:
    --port <port>   Port to listen on (default: 5005)
    --host <host>   Host to bind to (default: 0.0.0.0)

RESET-PASSWORD OPTIONS:
    --email <email>   Email of the user whose password should be reset

REENCRYPT-SECRETS OPTIONS:
    --replace-signing-keys  Also replace the keys that sign MCP access tokens, after a leak

GROUPS COMMANDS:
    groups lint
    groups format

ENVIRONMENT VARIABLES:
    DB_URI              Database connection URI
                        SQLite:     sqlite:./path/to/db.sqlite
                        PostgreSQL: postgres://user:pass@host:port/database
    BETTER_AUTH_SECRET  Secret key for signing auth sessions (auto-generated if not set)
    BETTER_AUTH_SECRETS Versioned secrets, to rotate the one above: 2:<new>,1:<previous>

EXAMPLES:
    # SQLite (default: sqlite:./db.sqlite)
    nao-chat-server serve --port 3000

    # SQLite with custom path
    DB_URI=sqlite:./data/chat.db nao-chat-server serve

    # PostgreSQL
    DB_URI=postgres://user:pass@localhost/mydb nao-chat-server serve
`);
}

function parseArgs(args: string[]): { command: string; options: Record<string, string> } {
	const options: Record<string, string> = {};
	let command = 'serve'; // default command

	let i = 0;
	while (i < args.length) {
		const arg = args[i];

		if (arg === '-h' || arg === '--help') {
			options['help'] = 'true';
			i++;
		} else if (arg.startsWith('--')) {
			const key = arg.slice(2);
			const value = args[i + 1];
			if (value && !value.startsWith('-')) {
				options[key] = value;
				i += 2;
			} else {
				options[key] = 'true';
				i++;
			}
		} else if (!arg.startsWith('-')) {
			// First non-flag argument is the command
			if (
				command === 'serve' &&
				['migrate', 'serve', 'reset-password', 'reencrypt-secrets', 'render-rules'].includes(arg)
			) {
				command = arg;
			}
			i++;
		} else {
			i++;
		}
	}

	return { command, options };
}

async function runServe(options: Record<string, string>): Promise<void> {
	const port = parseInt(options['port'] || '5005', 10);
	const host = options['host'] || '0.0.0.0';
	const { startServer } = await import('./app');
	const { default: dbConfig, Dialect } = await import('./db/dbConfig');
	const { dialect, dbUrl } = dbConfig;
	const buildInfo = getBuildInfo();

	// Set up global error handlers to prevent server crashes
	process.on('uncaughtException', (err) => {
		console.error('❌ Uncaught exception (server continuing):', err);
	});

	process.on('unhandledRejection', (reason, promise) => {
		console.error('❌ Unhandled rejection (server continuing):', reason);
		console.error('   Promise:', promise);
	});

	// Run migrations before starting the server
	try {
		await runMigrateCommand();
	} catch {
		console.error('❌ Failed to run migrations, aborting server start');
		process.exit(1);
	}

	console.log(`\n🚀 Starting nao chat server...`);
	if (buildInfo) {
		console.log(`   Build: ${buildInfo.commitShort} (${buildInfo.buildTime})`);
	}
	console.log(`   Database: ${dialect}${dialect === Dialect.Sqlite ? ` (${dbUrl})` : ''}`);
	console.log(`   Listening on: ${host}:${port}`);

	try {
		await startServer({ port, host });
	} catch (err) {
		console.error('❌ Failed to start server:', err);
		process.exit(1);
	}
}

async function runResetPassword(options: Record<string, string>): Promise<void> {
	const email = options['email']?.trim();
	if (!email) {
		console.error('❌ Missing required option: --email <email>');
		process.exit(1);
	}

	const { hashPassword } = await import('better-auth/crypto');
	const accountQueries = await import('./queries/account.queries');
	const userQueries = await import('./queries/user.queries');
	const user = (await userQueries.getUser({ email })) ?? (await userQueries.getUser({ email: email.toLowerCase() }));
	if (!user) {
		console.error(`❌ No user found with email "${email}"`);
		process.exit(1);
	}

	const account = await accountQueries.getAccountById(user.id);
	if (!account?.password) {
		console.error(`❌ ${user.email} signs in via SSO/OAuth and has no password to reset.`);
		process.exit(1);
	}

	const temporaryPassword = crypto.randomBytes(12).toString('base64url');
	const hashedPassword = await hashPassword(temporaryPassword);
	await accountQueries.updateAccountPassword(account.id, hashedPassword, user.id);

	console.log(`\n✓ Password reset for ${user.email}`);
	console.log(`   Temporary password: ${temporaryPassword}`);
	console.log(`   You'll be prompted to choose a new password after logging in.\n`);
	process.exit(0);
}

async function runReencryptSecrets(options: Record<string, string>): Promise<void> {
	const { deleteSigningKeys, reencryptStoredSecrets } = await import('./services/secret-rotation.service');
	try {
		if (options['replace-signing-keys']) {
			await deleteSigningKeys();
			console.log('✓ Deleted the MCP signing keys, new ones are created on the next sign-in');
		}
		const { reencrypted, unreadable } = await reencryptStoredSecrets();
		console.log(`✓ Re-encrypted ${reencrypted} stored secrets`);
		if (Object.keys(unreadable).length > 0) {
			console.error('❌ No configured secret can read these values, they were left as they are:');
			for (const [column, count] of Object.entries(unreadable)) {
				console.error(`   ${column}: ${count}`);
			}
			process.exit(1);
		}
		process.exit(0);
	} catch (error) {
		console.error(`❌ ${error instanceof Error ? error.message : String(error)}`);
		process.exit(1);
	}
}

async function runMigrateCommand(): Promise<void> {
	const { default: dbConfig, Dialect } = await import('./db/dbConfig');
	const { runMigrations } = await import('./db/migrate');
	const migrationsFolder = dbConfig.dialect === Dialect.Postgres ? 'migrations-postgres' : 'migrations-sqlite';

	try {
		await runMigrations({
			dbType: dbConfig.dialect,
			connectionString: dbConfig.dbUrl,
			migrationsPath: path.join(getExecutableDir(), migrationsFolder),
		});
	} catch {
		process.exit(1);
	}
}

/** Used by `nao sync`, so it must not load the env, the database or the auth secret. */
function renderSharedRules(): void {
	try {
		const source = fs.readFileSync(0, 'utf-8');
		process.stdout.write(renderConditionalGroupBlocks(source, { enforced: true, groupNames: [] }));
	} catch (error) {
		console.error(error instanceof Error ? error.message : String(error));
		process.exit(1);
	}
}

async function runGroupsCommand(args: string[]): Promise<void> {
	const [subcommand] = args;
	const { GROUPS_CONFIG_FILENAME, lintGroupsFile } = await import('./services/groups-config.service');
	const { formatGroupsConfig } = await import('./services/groups-config-cli.service');
	const filename = path.join(process.cwd(), GROUPS_CONFIG_FILENAME);
	switch (subcommand) {
		case 'lint': {
			const config = lintGroupsFile(process.cwd());
			console.log(`${GROUPS_CONFIG_FILENAME} is valid.`);
			if (!config.protectedTables && hasSecurityPolicies(config)) {
				console.log(
					'Row and column policies are checked against the protected tables saved on the server when you deploy. Declare protected_tables to check them here.',
				);
			}
			return;
		}
		case 'format': {
			const formatted = formatGroupsConfig(fs.readFileSync(filename, 'utf8'));
			fs.writeFileSync(filename, formatted);
			console.log(`Formatted ${GROUPS_CONFIG_FILENAME}.`);
			return;
		}
		default:
			throw new Error('Usage: nao-chat-server groups lint|format');
	}
}

function hasSecurityPolicies(config: NormalizedUserGroupsConfig): boolean {
	return [config.allUsers, ...config.groups].some(
		(settings) => settings.rowPolicies.policies.length > 0 || settings.columnPolicies.policies.length > 0,
	);
}

async function main(): Promise<void> {
	const args = process.argv.slice(2);
	if (args[0] === 'groups' || args[0] === 'group') {
		await runGroupsCommand(args.slice(1));
		return;
	}
	const { command, options } = parseArgs(args);

	if (options['help']) {
		printHelp();
		process.exit(0);
	}

	if (command === 'render-rules') {
		renderSharedRules();
		return;
	}

	await import('./env');
	// Ensure auth secret is available before any command that needs the database
	ensureAuthSecret();

	switch (command) {
		case 'migrate':
			await runMigrateCommand();
			break;
		case 'reset-password':
			await runResetPassword(options);
			break;
		case 'reencrypt-secrets':
			await runReencryptSecrets(options);
			break;
		case 'serve':
			await runServe(options);
			break;
		default:
			console.error(`Unknown command: ${command}`);
			printHelp();
			process.exit(1);
	}
}

main();
