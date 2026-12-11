import { mkdirSync } from 'fs';
import { join } from 'path';
import { beforeEach, describe, expect, it } from 'vitest';

import { getConnections } from '../../src/agents/user-rules';
import { SystemPrompt } from '../../src/components/ai/system-prompt';
import { renderToMarkdown } from '../../src/lib/markdown';
import { useTemporaryFolders } from '../helpers/temporary-folders';

function renderWith(connections: { type: string; database: string }[]): string {
	return renderToMarkdown(SystemPrompt({ connections }));
}

function sqlQueryRulesSection(markdown: string): string {
	const start = markdown.indexOf('## SQL Query Rules');
	const end = markdown.indexOf('## Citations Rules');
	return markdown.slice(start, end);
}

describe('dialect-aware system prompt', () => {
	it('injects Oracle row limit guidance', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'oracle', database: 'db' }]));
		expect(section).toContain('**Oracle dialect:** Use `FETCH FIRST N ROWS ONLY` instead of `LIMIT N`');
	});
	it('omits dialect rules when no matching connection is present', () => {
		const markdown = renderWith([{ type: 'duckdb', database: 'analytics' }]);
		expect(markdown).not.toContain('dialect:');
		expect(markdown).not.toContain('SELECT DISTINCT ON');
	});

	it('injects Redshift dialect rules when a redshift connection is present', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'redshift', database: 'analytics' }]));

		expect(section).toContain('**Redshift dialect:** Do not use `SELECT DISTINCT ON (...)`');
		expect(section).toContain('`ROW_NUMBER() OVER (PARTITION BY ... ORDER BY ...)`');
		expect(section).toContain('compute each percentile in its own CTE');
		expect(section).toContain('`LISTAGG(DISTINCT ...)` with `PERCENTILE_CONT`');
		expect(section).toContain('Use the `||` operator instead');
		expect(section).toContain("`DATEDIFF('year', birthdate, CURRENT_DATE)`");
		expect(section).toContain('`COUNT(CASE WHEN ... THEN 1 END)`');
	});

	it('matches dialects case-insensitively', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'RedShift', database: 'analytics' }]));
		expect(section).toContain('**Redshift dialect:**');
	});

	it('renders each dialect rule as its own bullet', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'redshift', database: 'analytics' }]));
		const redshiftBullets = section
			.split('\n')
			.filter((line) => line.startsWith('- ') && (line.includes('Redshift dialect') || line.includes('Do not')));
		expect(redshiftBullets.length).toBe(6);
	});

	it('keeps existing dialect guidance for T-SQL, BigQuery and MySQL', () => {
		const tsql = sqlQueryRulesSection(renderWith([{ type: 'mssql', database: 'db' }]));
		expect(tsql).toContain('**T-SQL dialect (Fabric/MSSQL):** Use `TOP N` instead of `LIMIT N`');

		const fabric = sqlQueryRulesSection(renderWith([{ type: 'fabric', database: 'db' }]));
		expect(fabric).toContain('**T-SQL dialect (Fabric/MSSQL):** Use `TOP N` instead of `LIMIT N`');

		const bigquery = sqlQueryRulesSection(renderWith([{ type: 'bigquery', database: 'db' }]));
		expect(bigquery).toContain('**BigQuery dialect:** Use backtick-quoted identifiers');

		const mysql = sqlQueryRulesSection(renderWith([{ type: 'mysql', database: 'db' }]));
		expect(mysql).toContain('**MySQL dialect:** Use backtick-quoted identifiers');
	});

	it('injects BigQuery rules for ILIKE, GROUP BY ALL and timestamp handling', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'bigquery', database: 'db' }]));

		expect(section).toContain('Do not use `ILIKE`');
		expect(section).toContain("`LOWER(col) LIKE LOWER('%pattern%')`");
		expect(section).toContain("`REGEXP_CONTAINS(col, r'(?i)pattern')`");
		expect(section).toContain('`GROUP BY ALL` is supported');
		expect(section).toContain('Wrong: `ts_col >= CURRENT_DATE()`');
		expect(section).toContain("`ts_col >= TIMESTAMP('2024-01-01')`");
		expect(section).toContain('only accept intervals up to `DAY`');
		expect(section).toContain('`DATE(ts_col) >= DATE_SUB(CURRENT_DATE(), INTERVAL 3 MONTH)`');
		expect(section).toContain('`CURRENT_TIMESTAMP()` instead of `NOW()`');
		expect(section).toContain("`DATE_TRUNC(col, MONTH)` instead of `DATE_TRUNC('month', col)`");
	});

	it('omits dialect rules when warehouse SQL is disabled by an exclusive semantic layer', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				connections: [
					{ type: 'bigquery', database: 'analytics' },
					{ type: 'clickhouse', database: 'events' },
				],
				semanticLayerMode: 'exclusive',
			}),
		);
		expect(markdown).not.toContain('dialect:');
		expect(markdown).not.toContain('indexes.md');
	});

	it('does not leak BigQuery rules into other dialects', () => {
		const tsql = sqlQueryRulesSection(renderWith([{ type: 'mssql', database: 'db' }]));
		expect(tsql).toContain('Do not use `GROUP BY ALL`');
		expect(tsql).not.toContain('`GROUP BY ALL` is supported');
		expect(tsql).not.toContain('`ILIKE`');
	});

	it('injects Snowflake rules for the functions and grouping it rejects', () => {
		const section = sqlQueryRulesSection(renderWith([{ type: 'snowflake', database: 'db' }]));

		expect(section).toContain('**Snowflake dialect:** Use `DATEDIFF(day, start, end)`');
		expect(section).toContain('`BOOLOR_AGG(col)`');
		expect(section).toContain('Prefer `GROUP BY ALL`');
		expect(section).toContain('`QUALIFY` only filters on a window function');
		expect(section).not.toContain('**BigQuery dialect:**');
	});

	it('does not send an exclusive semantic layer project to the warehouse', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({ connections: [{ type: 'bigquery', database: 'db' }], semanticLayerMode: 'exclusive' }),
		);
		const localDatabase = markdown.slice(markdown.indexOf('## The local database'));

		expect(localDatabase).toContain('Warehouse data only reaches this database as an earlier result');
		expect(localDatabase).not.toContain('database_id, then');
	});

	it('gives the local DuckDB its own rules, whatever the warehouse', () => {
		const markdown = renderWith([{ type: 'bigquery', database: 'db' }]);
		const localDatabase = markdown.slice(markdown.indexOf('## The local database'));

		expect(localDatabase).toContain('instead of `SAFE_DIVIDE`');
		expect(localDatabase).toContain('`regexp_matches(col, pattern)` instead of `REGEXP_CONTAINS`');
		expect(localDatabase).toContain('Those `query_…` tables exist only here, never in the warehouse');
	});

	it('injects the ClickHouse tool-call rule under Tool Calls', () => {
		const markdown = renderWith([{ type: 'clickhouse', database: 'events' }]);
		const toolCalls = markdown.slice(markdown.indexOf('## Tool Calls'), markdown.indexOf('## SQL Query Rules'));
		expect(toolCalls).toContain('use `indexes.md` to see how the table is ordered and indexed');
	});

	it('injects the BigQuery parameter-limit recovery under Tool Calls', () => {
		const markdown = renderWith([{ type: 'bigquery', database: 'analytics' }]);
		const toolCalls = markdown.slice(markdown.indexOf('## Tool Calls'), markdown.indexOf('## SQL Query Rules'));
		expect(toolCalls).toContain('use `execute_sql` with `database_id: duckdb_local`');
	});
});

describe('dialect rules end-to-end from a synced project folder', () => {
	const createTemporaryFolder = useTemporaryFolders();
	let projectFolder: string;

	beforeEach(() => {
		projectFolder = createTemporaryFolder('nao-dialect-');
		mkdirSync(join(projectFolder, 'databases', 'type=redshift', 'database=analytics'), { recursive: true });
	});

	it('discovers a redshift connection and injects its dialect rules', () => {
		const connections = getConnections(projectFolder);
		expect(connections).toEqual([{ type: 'redshift', database: 'analytics' }]);

		const markdown = renderToMarkdown(SystemPrompt({ connections }));
		expect(markdown).toContain('**Redshift dialect:** Do not use `SELECT DISTINCT ON (...)`');
		expect(markdown).toContain('`COUNT(CASE WHEN ... THEN 1 END)`');
	});
});
