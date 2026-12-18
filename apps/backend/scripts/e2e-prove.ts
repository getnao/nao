/**
 * Proves that a change fixes what an e2e test checks: the test must fail on the base branch and pass on this checkout.
 * The tests, helpers and recordings come from this checkout; only the app that runs changes.
 *
 *   npm run -w @nao/backend e2e:prove -- tests/e2e/chat-ui.test.ts [--base origin/main]
 *
 * Exits 0 when proved, 1 when not proved, 2 when the base app could not be prepared, 3 when the test did not reach
 * its assertions on the base (a hook failed, so its failure proves nothing).
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

const BACKEND_DIR = path.join(import.meta.dir, '..');
const REPOSITORY_DIR = path.join(BACKEND_DIR, '..', '..');
const NODE_MODULES_DIRS = ['.', 'apps/backend', 'apps/frontend', 'apps/shared'];

type Outcome = 'passed' | 'failed' | 'not-run';

const { files, base } = parseArguments(process.argv.slice(2));
const baseDir = fs.mkdtempSync(path.join(os.tmpdir(), 'nao-e2e-base-'));

try {
	prepareBase(baseDir, base, files);
} catch (error) {
	console.error(`\n✗ Could not prepare ${base}: ${error instanceof Error ? error.message : String(error)}`);
	removeBase(baseDir);
	process.exit(2);
}

console.log(`\n▶ Running on ${base}`);
const baseOutcome = runTests(files, { E2E_APP_DIR: baseDir });
console.log('\n▶ Running on this checkout');
const headOutcome = runTests(files, {});
removeBase(baseDir);

console.log(`\n${base}: ${baseOutcome}, this checkout: ${headOutcome}`);
if (baseOutcome === 'not-run') {
	console.error(`✗ The tests did not reach their assertions on ${base}, so their failure proves nothing.`);
	process.exit(3);
}
if (baseOutcome === 'failed' && headOutcome === 'passed') {
	console.log('✓ Proved: the tests fail on the base and pass with this change.');
	process.exit(0);
}
console.error('✗ Not proved: the tests must fail on the base and pass on this checkout.');
process.exit(1);

function parseArguments(args: string[]): { files: string[]; base: string } {
	const baseIndex = args.indexOf('--base');
	const parsedBase = baseIndex === -1 ? 'origin/main' : args[baseIndex + 1];
	const parsedFiles =
		baseIndex === -1 ? args : args.filter((_arg, index) => index < baseIndex || index > baseIndex + 1);
	if (parsedFiles.length === 0 || !parsedBase) {
		console.error('Usage: npm run -w @nao/backend e2e:prove -- <test files> [--base <ref>]');
		process.exit(1);
	}
	return { files: parsedFiles, base: parsedBase };
}

/** A worktree of the base that reuses this checkout's dependencies, with its frontend built when a test needs it. */
function prepareBase(directory: string, ref: string, testFiles: string[]): void {
	run('git', ['worktree', 'add', '--detach', directory, ref], REPOSITORY_DIR);
	for (const relative of NODE_MODULES_DIRS) {
		const source = path.join(REPOSITORY_DIR, relative, 'node_modules');
		if (fs.existsSync(source)) {
			linkDependencies(source, path.join(directory, relative, 'node_modules'));
		}
	}
	const needsFrontend = testFiles.some((file) =>
		fs.readFileSync(path.resolve(BACKEND_DIR, file), 'utf8').includes('useE2eBrowser'),
	);
	if (needsFrontend) {
		console.log(`\n▶ Building the frontend of ${ref}`);
		run('npx', ['vite', 'build'], path.join(directory, 'apps', 'frontend'));
	}
}

/**
 * Links each package of `source` into `target`. Workspace packages are relative links (`@nao/shared` ->
 * `../../apps/shared`), copied as they are so that they resolve to the base's own code, not this checkout's.
 */
function linkDependencies(source: string, target: string): void {
	fs.mkdirSync(target, { recursive: true });
	for (const entry of fs.readdirSync(source, { withFileTypes: true })) {
		const sourcePath = path.join(source, entry.name);
		const targetPath = path.join(target, entry.name);
		if (entry.isSymbolicLink()) {
			fs.symlinkSync(fs.readlinkSync(sourcePath), targetPath);
		} else if (entry.name.startsWith('@')) {
			linkDependencies(sourcePath, targetPath);
		} else {
			fs.symlinkSync(sourcePath, targetPath, 'dir');
		}
	}
}

function runTests(testFiles: string[], env: Record<string, string>): Outcome {
	const report = path.join(os.tmpdir(), `nao-e2e-prove-${process.pid}-${Date.now()}.json`);
	const { status } = spawnSync(
		'npx',
		[
			'vitest',
			'run',
			'--config',
			'vitest.e2e.config.ts',
			'--reporter=default',
			'--reporter=json',
			`--outputFile.json=${report}`,
			...testFiles,
		],
		{ cwd: BACKEND_DIR, env: { ...process.env, ...env }, stdio: 'inherit' },
	);
	const outcome = readOutcome(report);
	fs.rmSync(report, { force: true });
	return outcome === 'passed' && status !== 0 ? 'not-run' : outcome;
}

/** A file that failed without a failed test failed in a hook or on import: its tests never ran. */
function readOutcome(report: string): Outcome {
	if (!fs.existsSync(report)) {
		return 'not-run';
	}
	const { testResults } = JSON.parse(fs.readFileSync(report, 'utf8')) as {
		testResults: { status: string; assertionResults: { status: string }[] }[];
	};
	const failedTests = testResults.flatMap((file) => file.assertionResults).filter((test) => test.status === 'failed');
	if (failedTests.length > 0) {
		return 'failed';
	}
	return testResults.every((file) => file.status === 'passed') ? 'passed' : 'not-run';
}

function removeBase(directory: string): void {
	spawnSync('git', ['worktree', 'remove', '--force', directory], { cwd: REPOSITORY_DIR, stdio: 'ignore' });
	fs.rmSync(directory, { recursive: true, force: true });
}

function run(command: string, args: string[], cwd: string): void {
	const result = spawnSync(command, args, { cwd, stdio: 'inherit' });
	if (result.status !== 0) {
		throw new Error(`${command} ${args.join(' ')} exited with ${result.status}`);
	}
}
