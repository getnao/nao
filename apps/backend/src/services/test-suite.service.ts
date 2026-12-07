import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

import { isTestFileName, TEST_OUTPUTS_FOLDER, TESTS_FOLDER, toExplorerTestPath } from '@nao/shared/test-paths';
import yaml from 'js-yaml';
import { z } from 'zod/v4';

import {
	type InvalidTestFile,
	type NewTestFile,
	testAssertionSchema,
	type TestCheck,
	testChecksSchema,
	type TestDataCheck,
	type TestDefinition,
	type TestSuite,
	type TestToolCheck,
} from '../types/test-run';

const testFileSchema = z
	.object({
		name: z.string().trim().min(1).nullish(),
		prompt: z.string().trim().min(1),
		sql: z.string().nullish(),
		database: z.string().trim().min(1).nullish(),
		assertions: z.array(testAssertionSchema).nullish(),
		checks: testChecksSchema.nullish(),
		tags: z.array(z.string().trim().min(1)).nullish(),
		owner: z.string().trim().min(1).nullish(),
	})
	.superRefine((file, context) => {
		const hasLegacyChecks = file.sql != null || file.database != null || file.assertions != null;
		if (file.checks != null && hasLegacyChecks) {
			context.addIssue({
				code: 'custom',
				message: "'checks' cannot be combined with 'sql', 'database', or 'assertions'",
				path: ['checks'],
			});
		}
	});

export function discoverTests(projectFolder: string): TestSuite {
	const testsFolder = path.join(projectFolder, TESTS_FOLDER);
	const tests: TestDefinition[] = [];
	const { paths, unreadableFolders } = listTestFiles(testsFolder);
	const invalidFiles: InvalidTestFile[] = [...unreadableFolders];

	for (const relativePath of paths) {
		const parsed = parseTestFile(testsFolder, relativePath);
		if (isInvalidTestFile(parsed)) {
			invalidFiles.push(parsed);
		} else {
			tests.push(parsed);
		}
	}

	return { tests, invalidFiles };
}

export function isInvalidTestFile(parsed: TestDefinition | InvalidTestFile): parsed is InvalidTestFile {
	return 'error' in parsed;
}

export function serializeTestFile(test: NewTestFile): string {
	const document: Record<string, unknown> = { name: test.name, prompt: test.prompt };
	if (test.sql) {
		document.sql = test.sql;
	}
	if (test.databaseId) {
		document.database = test.databaseId;
	}
	if (test.tags?.length) {
		document.tags = test.tags;
	}
	if (test.owner) {
		document.owner = test.owner;
	}
	return yaml.dump(document, { lineWidth: -1 });
}

export function testDefinitionToChecks(test: TestDefinition): TestCheck[] {
	const checks: TestCheck[] = [];
	if (test.sql) {
		checks.push({
			type: 'data',
			...(test.dataCheckId && { id: test.dataCheckId }),
			sql: test.sql,
			...(test.databaseId && { database: test.databaseId }),
		});
	}
	checks.push(
		...test.assertions.map(
			(assertion): TestToolCheck => ({
				type: 'tool',
				...(assertion.id && { id: assertion.id }),
				tool: assertion.tool,
				...(assertion.args && { args: assertion.args }),
				min_count: assertion.min_count,
			}),
		),
		...test.judges,
	);
	return checks;
}

/** Candidate explorer paths for a new test file, the first one free being used. */
export function newTestFilePaths(name: string, maxCandidates = 20): string[] {
	const slug =
		name
			.toLowerCase()
			.normalize('NFKD')
			.replace(/[^a-z0-9]+/g, '-')
			.replace(/^-+|-+$/g, '')
			.slice(0, 60) || 'test';
	return Array.from({ length: maxCandidates }, (_, index) =>
		toExplorerTestPath(index === 0 ? `${slug}.yml` : `${slug}-${index + 1}.yml`),
	);
}

export function filterTests(
	tests: TestDefinition[],
	selection: { paths?: string[]; tags?: string[] },
): TestDefinition[] {
	const paths = selection.paths?.length ? new Set(selection.paths) : null;
	const tags = selection.tags?.length ? new Set(selection.tags) : null;
	return tests.filter((test) => {
		if (paths && !paths.has(test.path)) {
			return false;
		}
		return !tags || test.tags.some((tag) => tags.has(tag));
	});
}

/** An unreadable folder is reported like an unreadable file, so it does not hide the tests of the other folders. */
function listTestFiles(testsFolder: string): { paths: string[]; unreadableFolders: InvalidTestFile[] } {
	if (!fs.existsSync(testsFolder)) {
		return { paths: [], unreadableFolders: [] };
	}
	const entries = collectTestFiles(testsFolder, '');
	return {
		paths: entries.filter((entry) => typeof entry === 'string').sort(),
		unreadableFolders: entries.filter((entry) => typeof entry !== 'string'),
	};
}

function collectTestFiles(folder: string, relativeFolder: string): (string | InvalidTestFile)[] {
	let entries: fs.Dirent[];
	try {
		entries = fs.readdirSync(folder, { withFileTypes: true });
	} catch (error) {
		return [{ path: relativeFolder || '.', error: `Unreadable folder: ${describeError(error)}` }];
	}
	return entries.flatMap((entry) => {
		const relativePath = relativeFolder ? `${relativeFolder}/${entry.name}` : entry.name;
		if (entry.isDirectory()) {
			return entry.name === TEST_OUTPUTS_FOLDER
				? []
				: collectTestFiles(path.join(folder, entry.name), relativePath);
		}
		return entry.isFile() && isTestFileName(entry.name) ? [relativePath] : [];
	});
}

function parseTestFile(testsFolder: string, relativePath: string): TestDefinition | InvalidTestFile {
	let content: string;
	try {
		content = fs.readFileSync(path.join(testsFolder, relativePath), 'utf-8');
	} catch (error) {
		return { path: relativePath, error: `Unreadable file: ${describeError(error)}` };
	}
	return parseTestContent(relativePath, content);
}

export function parseTestContent(relativePath: string, content: string): TestDefinition | InvalidTestFile {
	let data: unknown;
	try {
		data = yaml.load(content, { schema: yaml.CORE_SCHEMA });
	} catch (error) {
		return { path: relativePath, error: `Invalid YAML: ${describeError(error)}` };
	}

	const parsed = testFileSchema.safeParse(data);
	if (!parsed.success) {
		return { path: relativePath, error: z.prettifyError(parsed.error) };
	}

	const test = parsed.data;
	const checks = test.checks ?? legacyChecks(test.sql, test.database, test.assertions);
	const dataCheck = checks.find((check): check is TestDataCheck => check.type === 'data');
	return {
		path: relativePath,
		name: test.name ?? path.basename(relativePath, path.extname(relativePath)),
		prompt: test.prompt,
		sql: dataCheck?.sql ?? null,
		databaseId: dataCheck?.database ?? test.database ?? null,
		assertions: checks
			.filter((check): check is TestToolCheck => check.type === 'tool')
			.map(({ id, tool, args, min_count }) => ({
				type: 'tool_call',
				...(id && { id }),
				tool,
				args,
				min_count,
			})),
		dataCheckId: dataCheck?.id ?? null,
		judges: checks.filter((check) => check.type === 'judge'),
		tags: [...new Set(test.tags ?? [])],
		owner: test.owner ?? null,
		hash: createHash('sha256').update(content).digest('hex'),
	};
}

function legacyChecks(
	sql: string | null | undefined,
	database: string | null | undefined,
	assertions: z.infer<typeof testAssertionSchema>[] | null | undefined,
): TestCheck[] {
	const checks: TestCheck[] = [];
	if (sql?.trim()) {
		checks.push({ type: 'data', sql: sql.trim(), ...(database && { database }) });
	}
	checks.push(
		...(assertions ?? []).map(
			(assertion): TestToolCheck => ({
				type: 'tool',
				...(assertion.id && { id: assertion.id }),
				tool: assertion.tool,
				...(assertion.args && { args: assertion.args }),
				min_count: assertion.min_count,
			}),
		),
	);
	return checks;
}

function describeError(error: unknown): string {
	return error instanceof Error ? error.message : String(error);
}
