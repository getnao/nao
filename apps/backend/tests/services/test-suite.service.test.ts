import fs from 'node:fs';
import path from 'node:path';

import { beforeEach, describe, expect, it } from 'vitest';

import {
	discoverTests,
	filterTests,
	newTestFilePaths,
	parseTestContent,
	serializeTestFile,
} from '../../src/services/test-suite.service';
import { extractConfiguredTestSettings } from '../../src/utils/nao-config';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const createTemporaryFolder = useTemporaryFolders();
let projectFolder: string;

beforeEach(() => {
	projectFolder = createTemporaryFolder('nao-test-suite-');
});

describe('discoverTests', () => {
	it('returns an empty suite when the project has no tests folder', () => {
		expect(discoverTests(projectFolder)).toEqual({ tests: [], invalidFiles: [] });
	});

	it('parses test files recursively, sorted by path, skipping outputs', () => {
		writeTestFile(
			'revenue.yml',
			'name: Revenue\nprompt: What is the revenue?\nsql: select 1\ntags: [finance, finance]',
		);
		writeTestFile('sales/orders.yaml', 'prompt: How many orders?\ndatabase: warehouse\nowner: ana@example.com');
		writeTestFile('outputs/results_1.yml', 'prompt: ignored');
		writeTestFile('notes.md', 'prompt: ignored');

		const suite = discoverTests(projectFolder);

		expect(suite.invalidFiles).toEqual([]);
		expect(suite.tests.map((test) => test.path)).toEqual(['revenue.yml', 'sales/orders.yaml']);
		expect(suite.tests[0]).toMatchObject({
			name: 'Revenue',
			prompt: 'What is the revenue?',
			sql: 'select 1',
			databaseId: null,
			assertions: [],
			tags: ['finance'],
			owner: null,
		});
		expect(suite.tests[1]).toMatchObject({
			name: 'orders',
			sql: null,
			databaseId: 'warehouse',
			owner: 'ana@example.com',
		});
		expect(suite.tests[0].hash).toMatch(/^[a-f0-9]{64}$/);
	});

	it('parses tool call assertions with their defaults', () => {
		writeTestFile(
			'assertions.yml',
			'prompt: Use the metric\nassertions:\n  - type: tool_call\n    tool: query_metrics\n    args:\n      metric: revenue',
		);

		const [test] = discoverTests(projectFolder).tests;

		expect(test.assertions).toEqual([
			{ type: 'tool_call', tool: 'query_metrics', args: { metric: 'revenue' }, min_count: 1 },
		]);
	});

	it('parses checks and converts legacy fields to the same internal shape', () => {
		const checked = parseTestContent(
			'checked.yml',
			[
				'prompt: Revenue',
				'checks:',
				'  - type: data',
				'    id: revenue',
				'    sql: select 1',
				'    database: warehouse',
				'  - type: tool',
				'    tool: execute_sql',
				'    match: subset',
				'  - type: judge',
				'    rule: Formatting differences only.',
				'    reviews: revenue',
				'    when: failed',
			].join('\n'),
		);
		const legacy = parseTestContent(
			'legacy.yml',
			'prompt: Revenue\nsql: select 1\ndatabase: warehouse\nassertions:\n  - type: tool_call\n    tool: execute_sql\n    match: subset',
		);

		expect(checked).toMatchObject({
			sql: 'select 1',
			databaseId: 'warehouse',
			dataCheckId: 'revenue',
			assertions: [{ type: 'tool_call', tool: 'execute_sql', match: 'subset', min_count: 1 }],
			judges: [{ type: 'judge', rule: 'Formatting differences only.', reviews: 'revenue', when: 'failed' }],
		});
		expect(legacy).toMatchObject({
			sql: 'select 1',
			databaseId: 'warehouse',
			dataCheckId: null,
			assertions: [{ type: 'tool_call', tool: 'execute_sql', match: 'subset', min_count: 1 }],
			judges: [],
		});
	});

	it.each([
		[
			'mixes checks and legacy fields',
			'prompt: A\nsql: select 1\nchecks:\n  - type: data\n    sql: select 1',
			'cannot be combined',
		],
		[
			'has two data checks',
			'prompt: A\nchecks:\n  - type: data\n    sql: select 1\n  - type: data\n    sql: select 2',
			'at most one data check',
		],
		[
			'has duplicate ids',
			'prompt: A\nchecks:\n  - type: data\n    id: result\n    sql: select 1\n  - type: tool\n    id: result\n    tool: execute_sql',
			'duplicate check id',
		],
		[
			'reviews an unknown check',
			'prompt: A\nchecks:\n  - type: judge\n    rule: Correct\n    reviews: unknown',
			'must name a data check id',
		],
		[
			'uses when failed without reviews',
			'prompt: A\nchecks:\n  - type: judge\n    rule: Correct\n    when: failed',
			"requires 'reviews'",
		],
	])('rejects a file that %s', (_, content, error) => {
		expect(parseTestContent('invalid.yml', content)).toMatchObject({ error: expect.stringContaining(error) });
	});

	it('reports invalid files instead of skipping them silently', () => {
		writeTestFile('broken.yml', 'prompt: [unclosed');
		writeTestFile('no-prompt.yml', 'name: Missing prompt');
		writeTestFile('valid.yml', 'prompt: Fine');

		const suite = discoverTests(projectFolder);

		expect(suite.tests.map((test) => test.path)).toEqual(['valid.yml']);
		expect(suite.invalidFiles.map((file) => file.path)).toEqual(['broken.yml', 'no-prompt.yml']);
		expect(suite.invalidFiles[0].error).toContain('Invalid YAML');
	});

	it.skipIf(process.getuid?.() === 0)('reports an unreadable folder and keeps the tests of the others', () => {
		writeTestFile('valid.yml', 'prompt: Fine');
		writeTestFile('locked/hidden.yml', 'prompt: Hidden');
		const lockedFolder = path.join(projectFolder, 'tests', 'locked');
		fs.chmodSync(lockedFolder, 0o000);

		try {
			const suite = discoverTests(projectFolder);

			expect(suite.tests.map((test) => test.path)).toEqual(['valid.yml']);
			expect(suite.invalidFiles).toEqual([
				{ path: 'locked', error: expect.stringContaining('Unreadable folder') },
			]);
		} finally {
			fs.chmodSync(lockedFolder, 0o755);
		}
	});

	it('keeps unquoted dates of assertion args as strings, as the agent sends them', () => {
		writeTestFile(
			'dates.yml',
			'prompt: Revenue since January\nassertions:\n  - type: tool_call\n    tool: query_metrics\n    args:\n      start_date: 2025-01-01',
		);

		const [test] = discoverTests(projectFolder).tests;

		expect(test.assertions[0].args).toEqual({ start_date: '2025-01-01' });
	});

	it('changes the hash when the file content changes', () => {
		writeTestFile('revenue.yml', 'prompt: What is the revenue?');
		const [before] = discoverTests(projectFolder).tests;
		writeTestFile('revenue.yml', 'prompt: What is the revenue in 2025?');
		const [after] = discoverTests(projectFolder).tests;

		expect(after.hash).not.toBe(before.hash);
	});
});

describe('filterTests', () => {
	it('keeps tests matching the selected paths and any of the selected tags', () => {
		writeTestFile('a.yml', 'prompt: A\ntags: [finance]');
		writeTestFile('b.yml', 'prompt: B\ntags: [sales]');
		writeTestFile('c.yml', 'prompt: C');
		const { tests } = discoverTests(projectFolder);

		expect(filterTests(tests, {}).map((test) => test.path)).toEqual(['a.yml', 'b.yml', 'c.yml']);
		expect(filterTests(tests, { tags: ['finance', 'sales'] }).map((test) => test.path)).toEqual(['a.yml', 'b.yml']);
		expect(filterTests(tests, { paths: ['b.yml', 'c.yml'], tags: ['sales'] }).map((test) => test.path)).toEqual([
			'b.yml',
		]);
	});
});

describe('serializeTestFile', () => {
	it('writes a test file that parses back to the same test', () => {
		const content = serializeTestFile({
			name: 'Revenue: 2025',
			prompt: 'What is the revenue?\nPer month.',
			sql: 'select month,\n  sum(amount) as revenue\nfrom orders\ngroup by 1',
			databaseId: 'warehouse',
			tags: ['finance'],
			owner: 'ana@example.com',
		});

		expect(parseTestContent('revenue.yml', content)).toMatchObject({
			name: 'Revenue: 2025',
			prompt: 'What is the revenue?\nPer month.',
			sql: 'select month,\n  sum(amount) as revenue\nfrom orders\ngroup by 1',
			databaseId: 'warehouse',
			tags: ['finance'],
			owner: 'ana@example.com',
		});
	});

	it('omits the optional fields that are not set', () => {
		expect(serializeTestFile({ name: 'Orders', prompt: 'How many orders?' })).toBe(
			'name: Orders\nprompt: How many orders?\n',
		);
	});
});

describe('newTestFilePaths', () => {
	it('slugifies the name and suffixes the following candidates', () => {
		expect(newTestFilePaths('Revenue per Month (2025)!', 3)).toEqual([
			'/tests/revenue-per-month-2025.yml',
			'/tests/revenue-per-month-2025-2.yml',
			'/tests/revenue-per-month-2025-3.yml',
		]);
		expect(newTestFilePaths('???', 1)).toEqual(['/tests/test.yml']);
	});
});

describe('extractConfiguredTestSettings', () => {
	it('uses the nao test defaults without a test section', () => {
		expect(extractConfiguredTestSettings(projectFolder)).toEqual({
			models: null,
			attempts: 1,
			threads: null,
			maxConcurrentThreads: null,
			tolerances: { rtol: 1e-5, atol: 1e-8 },
			schedules: [],
			errors: [],
		});
	});

	it('reads models, k, threads, max concurrent threads and comparison tolerances', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			'test:\n  models: [openai:gpt-4.1, anthropic:claude-sonnet-4-5]\n  k: 3\n  threads: 8\n  max_concurrent_threads: 16\n  comparison:\n    decimals: 4',
		);

		expect(extractConfiguredTestSettings(projectFolder)).toEqual({
			models: [
				{ provider: 'openai', modelId: 'gpt-4.1' },
				{ provider: 'anthropic', modelId: 'claude-sonnet-4-5' },
			],
			attempts: 3,
			threads: 8,
			maxConcurrentThreads: 16,
			tolerances: { rtol: 1e-5, atol: 1e-8, decimals: 4 },
			schedules: [],
			errors: [],
		});
	});

	it('reports invalid values instead of falling back to the defaults', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			'test:\n  models: [openai:gpt-4.1, unknown:model, nocolon]\n  k: 0\n  threads: 0\n  max_concurrent_threads: 0\n  comparison:\n    decimals: -1',
		);

		const settings = extractConfiguredTestSettings(projectFolder);

		expect(settings.models).toEqual([{ provider: 'openai', modelId: 'gpt-4.1' }]);
		expect(settings.errors).toEqual([
			'test.models has an invalid entry "unknown:model", expected \'provider:model_id\'.',
			'test.models has an invalid entry "nocolon", expected \'provider:model_id\'.',
			'test.k must be an integer of at least 1, got 0.',
			'test.threads must be an integer of at least 1, got 0.',
			'test.max_concurrent_threads must be an integer of at least 1, got 0.',
			expect.stringContaining('test.comparison is invalid'),
		]);
	});

	it('reads the reasoning efforts of a model, all of them or the ones listed from the lowest', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			[
				'test:',
				'  models:',
				'    - openai:gpt-4.1',
				'    - model: openai:gpt-5',
				'      reasoning_efforts: [high, low]',
				'    - model: anthropic:claude-opus-4-6',
				'      reasoning_efforts: all',
			].join('\n'),
		);

		expect(extractConfiguredTestSettings(projectFolder)).toMatchObject({
			models: [
				{ provider: 'openai', modelId: 'gpt-4.1' },
				{ provider: 'openai', modelId: 'gpt-5', reasoningEfforts: ['low', 'high'] },
				{
					provider: 'anthropic',
					modelId: 'claude-opus-4-6',
					reasoningEfforts: ['low', 'medium', 'high', 'max'],
				},
			],
			errors: [],
		});
	});

	it('reads the credential ID of a model', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			'test:\n  models:\n    - model: openai:gpt-5\n      llm_config_id: credential-b',
		);

		expect(extractConfiguredTestSettings(projectFolder)).toMatchObject({
			models: [{ provider: 'openai', modelId: 'gpt-5', llmConfigId: 'credential-b' }],
			errors: [],
		});
	});

	it('reports reasoning efforts a model does not support', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			[
				'test:',
				'  models:',
				'    - model: openai:gpt-5',
				'      reasoning_efforts: [low, extreme]',
				'    - model: openai:gpt-4.1',
				'      reasoning_efforts: all',
				'    - model: openai:gpt-5',
				'      reasoning_effort: [low]',
			].join('\n'),
		);

		const settings = extractConfiguredTestSettings(projectFolder);

		expect(settings.models).toBeNull();
		expect(settings.errors).toEqual([
			'test.models reasoning_efforts of openai:gpt-5 has unsupported efforts "extreme", expected some of minimal, low, medium, high, max.',
			'test.models reasoning_efforts of openai:gpt-4.1: this model has no reasoning efforts to pick.',
			'test.models has an invalid entry {"model":"openai:gpt-5","reasoning_effort":["low"]}, expected { model: \'provider:model_id\', llm_config_id: \'credential-id\', reasoning_efforts: [low, high] or all }.',
		]);
	});

	it('reads the schedules, whose models and attempts are the ones of the project unless they set theirs', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			[
				'test:',
				'  schedules:',
				'    - cron: 0 6 * * *',
				'    - cron: 30 8 * * 1',
				'      tags: [smoke, finance]',
				'      models: [openai:gpt-4.1]',
				'      k: 3',
			].join('\n'),
		);

		expect(extractConfiguredTestSettings(projectFolder)).toMatchObject({
			schedules: [
				{ cron: '0 6 * * *', tags: [], models: null, attempts: null },
				{
					cron: '30 8 * * 1',
					tags: ['smoke', 'finance'],
					models: [{ provider: 'openai', modelId: 'gpt-4.1' }],
					attempts: 3,
				},
			],
			errors: [],
		});
	});

	it('reports the invalid schedules and keeps the valid ones', () => {
		fs.writeFileSync(
			path.join(projectFolder, 'nao_config.yaml'),
			[
				'test:',
				'  schedules:',
				'    - cron: 0 6 * * *',
				'    - cron: "*/5 * * * *"',
				'    - tags: [smoke]',
				'    - cron: 0 7 * * *',
				'      tags: smoke',
				'      k: 0',
			].join('\n'),
		);

		const settings = extractConfiguredTestSettings(projectFolder);

		expect(settings.schedules).toEqual([{ cron: '0 6 * * *', tags: [], models: null, attempts: null }]);
		expect(settings.errors).toEqual([
			'test.schedules has an invalid entry: Schedule the tests at most once an hour.',
			'test.schedules has an invalid entry: expected a \'cron\', got {"tags":["smoke"]}.',
			'test.schedules tags must be a list of tags, got "smoke".',
			'test.schedules k must be an integer of at least 1, got 0.',
		]);
	});
});

function writeTestFile(relativePath: string, content: string) {
	const filePath = path.join(projectFolder, 'tests', relativePath);
	fs.mkdirSync(path.dirname(filePath), { recursive: true });
	fs.writeFileSync(filePath, content);
}
