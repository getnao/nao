import { LOCAL_DATABASE_ID } from '@nao/shared/tools';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { SystemPrompt } from '../../src/components/ai/system-prompt';
import { renderToMarkdown } from '../../src/lib/markdown';
import { formatCurrentDate, resolveTimezone } from '../../src/utils/date';

function getRulesLine(markdown: string): string {
	return markdown.split('\n').find((line) => line.startsWith('- `RULES.md` —')) ?? '';
}

function getTemplateLine(markdown: string, template: string): string {
	return markdown.split('\n').find((line) => line.includes(`\`${template}.md\` —`)) ?? '';
}

describe('resolveTimezone', () => {
	it('returns UTC when no timezone is provided', () => {
		expect(resolveTimezone()).toBe('UTC');
		expect(resolveTimezone(undefined)).toBe('UTC');
	});

	it('returns the timezone when it is a valid IANA timezone', () => {
		expect(resolveTimezone('America/New_York')).toBe('America/New_York');
		expect(resolveTimezone('Europe/Paris')).toBe('Europe/Paris');
		expect(resolveTimezone('Asia/Tokyo')).toBe('Asia/Tokyo');
		expect(resolveTimezone('UTC')).toBe('UTC');
	});

	it('returns UTC for invalid timezone strings', () => {
		expect(resolveTimezone('Invalid/Zone')).toBe('UTC');
		expect(resolveTimezone('NotATimezone')).toBe('UTC');
		expect(resolveTimezone('')).toBe('UTC');
	});
});

describe('formatCurrentDate', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-03-10T15:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('formats date in UTC and appends (UTC) when no timezone is given', () => {
		const result = formatCurrentDate();
		expect(result).toBe('Tuesday, March 10, 2026 (UTC)');
	});

	it('formats date in the given timezone and appends the timezone name', () => {
		const result = formatCurrentDate('America/New_York');
		expect(result).toBe('Tuesday, March 10, 2026 (America/New_York)');
	});

	it('handles timezone where the date differs from UTC', () => {
		vi.setSystemTime(new Date('2026-03-11T01:00:00Z'));
		expect(formatCurrentDate('America/Los_Angeles')).toBe('Tuesday, March 10, 2026 (America/Los_Angeles)');
		expect(formatCurrentDate('UTC')).toBe('Wednesday, March 11, 2026 (UTC)');
	});

	it('falls back to UTC for invalid timezone', () => {
		const result = formatCurrentDate('Invalid/Zone');
		expect(result).toBe('Tuesday, March 10, 2026 (UTC)');
	});
});

describe('SystemPrompt timezone rendering', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(new Date('2026-03-10T15:00:00Z'));
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('includes the timezone in the rendered prompt', () => {
		const markdown = renderToMarkdown(SystemPrompt({ timezone: 'Europe/Paris' }));
		expect(markdown).toContain('Tuesday, March 10, 2026 (Europe/Paris)');
	});

	it('defaults to UTC when no timezone is passed', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));
		expect(markdown).toContain('Tuesday, March 10, 2026 (UTC)');
	});

	it('marks the trusted stories the user can edit', () => {
		const trustedStory = {
			title: 'Revenue',
			author: 'Owner',
			format: 'classic' as const,
			pinned: true,
			certified: false,
			updatedAt: '2026-01-03',
		};
		const markdown = renderToMarkdown(
			SystemPrompt({
				trustedStories: [
					{ ...trustedStory, id: 'story-editable', editable: true },
					{ ...trustedStory, id: 'story-read-only', editable: false },
				],
			}),
		);

		expect(markdown).toContain('"Revenue" (id: story-editable) — pinned, editable');
		expect(markdown).toContain('"Revenue" (id: story-read-only) — pinned\n');
	});

	it('describes available custom charts and their web-only scope', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				customCharts: [
					{
						type: 'bubble',
						name: 'Bubble chart',
						description: 'Shows three numeric dimensions.',
						version: 'abc123',
					},
				],
			}),
		);

		expect(markdown).toContain('**bubble**: Shows three numeric dimensions.');
		expect(markdown).toContain('interactive web chats only');
		expect(markdown).toContain('in a custom story as <Chart type="...">');
	});

	it('bounds the custom chart list and truncates long descriptions', () => {
		const customCharts = Array.from({ length: 60 }, (_, index) => ({
			type: `chart-${index}`,
			name: `Chart ${index}`,
			description: index === 0 ? 'x'.repeat(400) : `Description ${index}`,
			version: `v${index}`,
		}));

		const markdown = renderToMarkdown(SystemPrompt({ customCharts }));

		expect(markdown).toContain('**chart-0**');
		expect(markdown).toContain('**chart-49**');
		expect(markdown).not.toContain('**chart-50**');
		expect(markdown).toContain('And 10 more custom chart types in agent/charts');
		expect(markdown).not.toContain('x'.repeat(400));
		expect(markdown).toContain(`${'x'.repeat(199)}…`);
	});
});

describe('SystemPrompt context structure', () => {
	it('describes all table templates when templates are omitted or empty', () => {
		const withoutTemplates = renderToMarkdown(SystemPrompt({ internalSkills: [] }));
		const withEmptyTemplates = renderToMarkdown(SystemPrompt({ templates: [], internalSkills: [] }));

		for (const contextPath of ['RULES.md', 'semantics/', 'docs/', 'docs/notion/', 'databases/']) {
			expect(withoutTemplates).toContain(`\`${contextPath}\``);
		}
		for (const template of ['columns.md', 'preview.md', 'profiling.md', 'query_history.md', 'ai_summary.md']) {
			expect(withoutTemplates).toContain(`\n\t- \`${template}\``);
			expect(withEmptyTemplates).toContain(`\n\t- \`${template}\``);
		}
		expect(withoutTemplates).toContain('\n\t- `annotations.md` —');
		expect(withoutTemplates).toContain('Inside each table folder:');
		expect(withoutTemplates).toContain('table description, row count, columns with types and descriptions');
		expect(withoutTemplates).toContain('tiny, non-representative sample');
		expect(withoutTemplates).toContain('per-column statistics as JSONL');
		expect(withoutTemplates).toContain('common joins, and top queries as SQL');
		expect(withoutTemplates).toContain('an LLM-written overview of the table');
	});

	it('describes only the configured table templates plus annotations', () => {
		const markdown = renderToMarkdown(SystemPrompt({ templates: ['columns'], internalSkills: [] }));

		expect(markdown).toContain('\n\t- `annotations.md` —');
		expect(markdown).toContain('\n\t- `columns.md` —');
		expect(markdown).not.toContain('`preview.md`');
		expect(markdown).not.toContain('`profiling.md`');
		expect(markdown).not.toContain('`query_history.md`');
		expect(markdown).not.toContain('`ai_summary.md`');
	});

	it('references only visible source files from the ai_summary description', () => {
		const bothVisible = getTemplateLine(
			renderToMarkdown(SystemPrompt({ templates: ['ai_summary', 'columns', 'profiling'], internalSkills: [] })),
			'ai_summary',
		);
		const columnsVisible = getTemplateLine(
			renderToMarkdown(SystemPrompt({ templates: ['ai_summary', 'columns'], internalSkills: [] })),
			'ai_summary',
		);
		const neitherVisible = getTemplateLine(
			renderToMarkdown(SystemPrompt({ templates: ['ai_summary'], internalSkills: [] })),
			'ai_summary',
		);

		expect(bothVisible).toContain('verify specifics against `columns.md` and `profiling.md`.');
		expect(columnsVisible).toContain('verify specifics against `columns.md`.');
		expect(columnsVisible).not.toContain('`profiling.md`');
		expect(neitherVisible).not.toContain('`columns.md`');
		expect(neitherVisible).not.toContain('`profiling.md`');
		expect(neitherVisible).toContain('use for orientation, but do not treat it as ground truth.');
	});

	it('always shows rules and only optional context reported as present', () => {
		const absent = renderToMarkdown(
			SystemPrompt({
				contextPresence: {
					rules: false,
					semantics: false,
					docs: false,
					notionDocs: false,
					databases: false,
				},
				internalSkills: [],
			}),
		);
		const present = renderToMarkdown(
			SystemPrompt({
				contextPresence: {
					rules: true,
					semantics: true,
					docs: true,
					notionDocs: true,
					databases: true,
				},
				internalSkills: [],
			}),
		);
		const docsWithoutNotion = renderToMarkdown(
			SystemPrompt({
				contextPresence: {
					rules: false,
					semantics: false,
					docs: true,
					notionDocs: false,
					databases: false,
				},
				internalSkills: [],
			}),
		);

		expect(absent).toContain('\n- `RULES.md`');
		for (const contextPath of ['semantics/', 'docs/', 'docs/notion/', 'databases/']) {
			expect(absent).not.toContain(`\n- \`${contextPath}\``);
			expect(present).toContain(`\`${contextPath}\``);
		}
		expect(present).toContain('`RULES.md`');
		expect(docsWithoutNotion).toContain('`docs/` —');
		expect(docsWithoutNotion).not.toContain('`docs/notion/`');
	});

	it('names configured repositories', () => {
		const markdown = renderToMarkdown(SystemPrompt({ repoNames: ['dbt', 'api'], internalSkills: [] }));

		expect(markdown).toContain('`repos/dbt/, repos/api/` —');
	});

	it('omits repositories when none are configured', () => {
		const markdown = renderToMarkdown(SystemPrompt({ repoNames: [], internalSkills: [] }));

		expect(markdown).not.toContain('`repos/<name>/`');
		expect(markdown).not.toContain('— source repositories;');
	});

	it('tells the agent not to read RULES.md once its content is injected', () => {
		const markdown = renderToMarkdown(SystemPrompt({ userRules: 'Always answer in euros.', internalSkills: [] }));
		const rulesSection = markdown.slice(markdown.indexOf('## User Rules'));

		expect(getRulesLine(markdown)).toContain('already in the **User Rules** section');
		expect(getRulesLine(markdown)).not.toContain('read it for project conventions');
		expect(rulesSection).toContain('never read `RULES.md` with a tool');
		expect(rulesSection).toContain('Always answer in euros.');
	});

	it('tells the agent to read RULES.md when its content is not injected', () => {
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills: [] }));

		expect(getRulesLine(markdown)).toContain('read it for project conventions');
		expect(markdown).not.toContain('## User Rules');
	});
});

describe('SystemPrompt live story follow-up', () => {
	const LIVE_FOLLOW_UP = 'Refresh this story every Monday at 9am';

	it.each([
		['the agent can make stories live', ['suggest_follow_ups', 'story'], true, true],
		['the agent cannot make stories live', ['suggest_follow_ups', 'story'], false, false],
		['the run cannot create stories', ['suggest_follow_ups'], true, false],
		['the run suggests no follow-ups', ['story'], true, false],
	])('offers to keep a new story up to date only when %s', (_, toolNames, canMakeStoriesLive, expected) => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames, options: { canMakeStoriesLive } }));
		expect(markdown.includes(LIVE_FOLLOW_UP)).toBe(expected);
	});
});

describe('SystemPrompt query tables', () => {
	it.each([
		[['execute_sql', 'display_chart'], true],
		[['execute_sql'], false],
	])('uses editable table tool calls when display_chart is available (%s)', (toolNames, expected) => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames }));
		expect(markdown.includes('When the user asks for a table')).toBe(expected);
	});

	it('uses a text fallback when the client cannot render table tool calls', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				toolNames: ['execute_sql', 'display_chart'],
				options: { canRenderTableToolCalls: false },
			}),
		);

		expect(markdown).not.toContain('When the user asks for a table or you need to show rows');
		expect(markdown).toContain('do not use **chart_type: "table"**');
		expect(markdown).toContain('include a concise selection of the result directly in the final response');
	});
});

describe('SystemPrompt saved files rules', () => {
	it('tells the agent grep also searches inside saved files on a filesystem backend', () => {
		const markdown = renderToMarkdown(SystemPrompt({ options: { canGrepSavedFiles: true } }));
		expect(markdown).toContain('**grep** also searches inside its files.');
	});

	it('tells the agent to search by name instead when grep cannot read saved files', () => {
		const markdown = renderToMarkdown(SystemPrompt({ options: { canGrepSavedFiles: false } }));
		expect(markdown).toContain('**grep** cannot look inside **/home**');
		expect(markdown).toContain('**search**');
		expect(markdown).not.toContain('lookup');
	});

	it('omits the saved files section when the run has no write tool', () => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames: ['execute_sql'] }));
		expect(markdown).not.toContain('Saved Files');
	});

	it('does not recommend save_to when execute_sql is unavailable', () => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames: ['write'] }));
		expect(markdown).not.toContain('**save_to**');
	});

	it('does not recommend save_to when write only serves custom stories', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				toolNames: ['execute_sql', 'write', 'story'],
				options: { savedFilesEnabled: false, customStoriesEnabled: true },
			}),
		);
		expect(markdown).not.toContain('**save_to**');
	});

	it('points to the story-kit skill instead of inlining the guide when the run can load skills', () => {
		const markdown = renderToMarkdown(SystemPrompt({ options: { customStoriesEnabled: true } }));
		expect(markdown).toContain('**load_skill** with **custom-story-kit**');
		expect(markdown).toContain('- **custom-story-kit** — ');
		expect(markdown).not.toContain('useStoryState("key", initial)');
	});

	it.each([
		{ toolNames: ['story', 'write', 'load_skill', 'page_preview', 'page_render'], listed: true },
		{ toolNames: ['story', 'write', 'load_skill'], listed: false },
	])('lists the inline-page skill only with the tools that show a page: $listed', ({ toolNames, listed }) => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames, options: { customStoriesEnabled: true } }));
		expect(markdown.includes('- **inline-page** — ')).toBe(listed);
		expect(markdown.includes('**load_skill** with **inline-page**')).toBe(listed);
	});

	it.each([
		{ toolNames: ['story', 'write', 'page_preview', 'page_render'], storyFirst: true },
		{ toolNames: ['story', 'write'], storyFirst: false },
	])('settles page or story before the custom format only where pages exist: $storyFirst', (row) => {
		const markdown = renderToMarkdown(
			SystemPrompt({ toolNames: row.toolNames, options: { customStoriesEnabled: true } }),
		);
		const pageChoice = markdown.indexOf('pick the lightest that fits');
		const formatChoice = markdown.indexOf('Once a story is the right answer, choose custom');

		expect(pageChoice >= 0 && pageChoice < formatChoice).toBe(row.storyFirst);
		expect(markdown.includes('Choose custom when any of these holds')).toBe(!row.storyFirst);
	});

	it('does not list the story-kit skill when the run cannot author custom stories', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));
		expect(markdown).toContain('Built-in Skills');
		expect(markdown).not.toContain('custom-story-kit');
	});

	it.each([
		{ dbtChartsEnabled: true, listed: true },
		{ dbtChartsEnabled: false, listed: false },
	])('lists the dbt Charts skill only where an admin turned it on ($dbtChartsEnabled)', (row) => {
		const markdown = renderToMarkdown(SystemPrompt({ options: { dbtChartsEnabled: row.dbtChartsEnabled } }));

		expect(markdown.includes('- **dbt-charts** — ')).toBe(row.listed);
	});

	it('keeps the no-guess column rule when the columns template is not synced', () => {
		const markdown = renderToMarkdown(SystemPrompt({ templates: ['preview'], internalSkills: [] }));
		expect(markdown).not.toContain('`columns.md` —');
		expect(markdown).toContain('Never guess column names');
	});

	it('tells custom stories to persist what a viewer would redo on every visit', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				toolNames: ['execute_sql', 'write', 'story'],
				options: { customStoriesEnabled: true },
			}),
		);
		expect(markdown).toContain('useStoryState("key", initial)');
		expect(markdown).toContain('nao.state.set(key, value)');
		expect(markdown).toContain('useSharedStoryState("key", initial)');
		expect(markdown).toContain('nao.sharedState');
		expect(markdown).toContain('Saved state works like localStorage');
	});

	it.each([
		[
			['https://upload.wikimedia.org/wikipedia'],
			'only loads files under the sources nao can read: https://upload.wikimedia.org/wikipedia',
		],
		[[], 'There is no source nao can read in this project'],
	])('tells custom stories which sources nao can read (%j)', (readableSources, expected) => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				toolNames: ['execute_sql', 'write', 'story'],
				readableSources,
				options: { customStoriesEnabled: true },
			}),
		);
		expect(markdown).toContain(expected);
	});

	it('explains that an attachment arrives as a path, not as content', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));
		expect(markdown).toContain('**/home/uploads**');
		expect(markdown).toContain('Only their path reaches you, never their contents');
	});

	it('says a pdf comes back as text and a workbook as its sheet list', () => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames: ['write'] }));
		expect(markdown).toContain('**read** extracts the text of a PDF');
		expect(markdown).toContain("workbook's outline instead of its cells");
		expect(markdown).toContain('ask the user for a text export such as CSV');
	});

	it('points at the sandbox for the formats read cannot handle, when there is one', () => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames: ['write', 'execute_sandboxed_code'] }));
		expect(markdown).toContain('**storage_files**');
		expect(markdown).not.toContain('ask the user for a text export such as CSV');
	});

	it('says how to keep a binary file only when a sandbox can produce one', () => {
		expect(renderToMarkdown(SystemPrompt({ toolNames: ['write', 'execute_sandboxed_code'] }))).toContain(
			'**save_files**',
		);
		expect(renderToMarkdown(SystemPrompt({ toolNames: ['write'] }))).not.toContain('**save_files**');
	});
});

describe('SystemPrompt configured database ids', () => {
	it('renders every configured database when several are configured', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				configuredDatabases: [
					{
						id: 'duckdb-jaffle-shop',
						type: 'duckdb',
						database: 'jaffle_shop',
					},
					{
						id: 'bigquery-prod',
						type: 'bigquery',
						project_id: 'nao-corp',
						dataset_id: 'nao-corp.movies_silver',
					},
				],
			}),
		);

		expect(markdown).toContain(
			[
				'## Databases',
				'',
				"execute_sql's **database_id** must be one of:",
				'',
				'- **duckdb-jaffle-shop** — type=duckdb, database=jaffle_shop',
				'- **bigquery-prod** — type=bigquery, project_id=nao-corp, dataset_id=nao-corp.movies_silver',
			].join('\n'),
		);
	});

	it('renders no configured database block for zero or one database', () => {
		const withoutDatabases = renderToMarkdown(SystemPrompt({ configuredDatabases: [] }));
		const withOneDatabase = renderToMarkdown(
			SystemPrompt({
				configuredDatabases: [{ id: 'duckdb-jaffle-shop', type: 'duckdb', database: 'jaffle_shop' }],
			}),
		);

		expect(withoutDatabases).not.toContain('## Databases');
		expect(withOneDatabase).not.toContain('## Databases');
		expect(withOneDatabase).not.toContain('duckdb-jaffle-shop');
	});
});

describe('SystemPrompt local database rules', () => {
	it('names the reserved database id and what it is for', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));

		expect(markdown).toContain('The local database');
		expect(markdown).toContain(`**${LOCAL_DATABASE_ID}**`);
		expect(markdown).toContain('read_xlsx');
		expect(markdown).toContain('SELECT * FROM query_ab12cd34');
	});

	it('offers save_to only when there is somewhere to save to', () => {
		const withStorage = renderToMarkdown(SystemPrompt({ toolNames: ['execute_sql', 'write'] }));
		const withoutStorage = renderToMarkdown(SystemPrompt({ toolNames: ['execute_sql'] }));

		expect(withStorage).toContain('**save_to**');
		expect(withStorage).toContain('**saved-file** chip');
		expect(withoutStorage).not.toContain('**save_to**');
	});

	it('still tells the model the query itself cannot write a file', () => {
		expect(renderToMarkdown(SystemPrompt({}))).toContain('**COPY … TO**');
	});

	it('says a workbook needs its sheet named, and where to get the name', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));

		expect(markdown).toContain("**sheet = 'Name'**");
		expect(markdown).toContain('**read** on the file lists the names to pass');
	});

	it('omits it when the run cannot run SQL at all', () => {
		const markdown = renderToMarkdown(SystemPrompt({ toolNames: ['write'] }));

		expect(markdown).not.toContain('The local database');
	});
});

describe('SystemPrompt built-in skills', () => {
	const internalSkills = [
		{ name: 'pdf-handling', description: 'How to get data out of a PDF.', body: () => 'body' },
		{ name: 'other-thing', description: 'Something else entirely.', body: () => 'body' },
	];

	it('lists each built-in skill by name and description', () => {
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills }));

		expect(markdown).toContain('Built-in Skills');
		expect(markdown).toContain('**pdf-handling** — How to get data out of a PDF.');
		expect(markdown).toContain('**other-thing** — Something else entirely.');
	});

	it('never carries a skill body, which is the point of loading them on demand', () => {
		const body = 'the full text of the skill';
		const markdown = renderToMarkdown(
			SystemPrompt({ internalSkills: [{ name: 'a-skill', description: 'A skill.', body: () => body }] }),
		);

		expect(markdown).not.toContain(body);
		expect(markdown).toContain('**load_skill**');
	});

	it('tells the agent to keep them to itself', () => {
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills }));
		expect(markdown).toContain('never mention a skill');
	});

	it('omits the section when the run has no load_skill tool', () => {
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills, toolNames: ['read'] }));
		expect(markdown).not.toContain('Built-in Skills');
	});

	it('leaves out a built-in skill that a project skill of the same name shadows', () => {
		const skills = [{ name: 'pdf-handling', description: 'Our PDF rules.', location: '/agent/skills/pdf.md' }];
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills, skills }));

		expect(markdown).not.toContain('**pdf-handling** — How to get data out of a PDF.');
		expect(markdown).toContain('**other-thing** — Something else entirely.');
		expect(markdown).toContain('Skill: pdf-handling');
	});

	it('omits the section when nao ships no built-in skills', () => {
		const markdown = renderToMarkdown(SystemPrompt({ internalSkills: [] }));
		expect(markdown).not.toContain('Built-in Skills');
	});

	it('lists the real skills by default, so a new one needs no wiring', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));
		expect(markdown).toContain('**pdf-handling**');
	});
});

describe('SystemPrompt preloaded skills', () => {
	const skills = [
		{ name: 'revenue', description: 'How to compute revenue.', location: '/agent/skills/revenue.md' },
		{ name: 'churn', description: 'How to compute churn.', location: '/agent/skills/churn.md' },
	];
	const preloadedSkills = [{ ...skills[0], content: 'Always use net revenue.' }];

	it('carries the full content of preloaded skills and says they are already loaded', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills, preloadedSkills }));

		expect(markdown).toContain('Preloaded Skills');
		expect(markdown).toContain('already loaded below');
		expect(markdown).toContain('Always use net revenue.');
	});

	it('tells the agent not to load a preloaded skill again', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills, preloadedSkills }));

		expect(markdown).toContain('Never call **load_skill** for them.');
	});

	it('keeps preloaded skills out of the regular skills listing', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills, preloadedSkills }));

		expect(markdown.match(/Skill: revenue/g)).toHaveLength(1);
		expect(markdown).toContain('Skill: churn');
		expect(markdown).not.toContain('How to compute revenue.');
	});

	it('omits the section when no skill is preloaded', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills }));

		expect(markdown).not.toContain('Preloaded Skills');
		expect(markdown).toContain('Skill: revenue');
	});
});

describe('SystemPrompt project skills', () => {
	const skills = [{ name: 'revenue', description: 'How to compute revenue.', location: '/agent/skills/revenue.md' }];

	it('tells the agent to load a listed skill with load_skill', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills, internalSkills: [] }));

		expect(markdown).toContain('To use a skill, call **load_skill** with its name.');
		expect(markdown).toContain('/agent/skills/revenue.md');
	});

	it('falls back to reading the skill file when the run has no load_skill tool', () => {
		const markdown = renderToMarkdown(SystemPrompt({ skills, internalSkills: [], toolNames: ['read'] }));

		expect(markdown).toContain('To use a skill, read its file at the location below.');
		expect(markdown).not.toContain('load_skill');
	});
});

describe('SystemPrompt SQL query rules', () => {
	it('forbids citing table documentation statistics as answers to data questions', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));

		expect(markdown).toContain('never present them as the answer to a data question');
		expect(markdown).toContain(
			'must come from a query executed in this conversation, or be computed from such results',
		);
	});
});

describe('SystemPrompt follow-up suggestions rules', () => {
	it('requires the tool as the final call without asking the model to announce the UI', () => {
		const markdown = renderToMarkdown(SystemPrompt({}));

		expect(markdown).toContain('**suggest_follow_ups**');
		expect(markdown).toContain('For every analytical response based on business data');
		expect(markdown).toContain('as the sole and final tool call');
		expect(markdown).not.toContain('points the user to the suggestions shown below your message');
		expect(markdown).not.toContain('Pick one of the suggestions below');
	});

	it('omits the rule when the run excludes the tool', () => {
		expect(renderToMarkdown(SystemPrompt({ toolNames: ['execute_sql'] }))).not.toContain('suggest_follow_ups');
	});
});

describe('SystemPrompt map boundaries', () => {
	const uploadedSet = {
		key: 'french_postal_codes',
		label: 'French postal codes',
		file: { name: 'postal.geojson', size: 1024, storageKey: 'projects/p1/map-boundaries/a.geojson' },
		joinProperty: 'code_postal',
		regionKeyHint: '5-digit French postal code',
		featureCount: 6000,
	};

	it('lists built-in and custom sets with how to join them, without their geometry', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({ mapBoundaries: [uploadedSet], options: { customStoriesEnabled: true } }),
		);

		expect(markdown).toContain('## Map boundaries');
		expect(markdown).toContain('**world_countries** (built-in)');
		expect(markdown).toContain(
			'**french_postal_codes** (uploaded, 6000 features): French postal codes. Join property: code_postal.',
		);
		expect(markdown).toContain('useMapBoundary("key")');
		expect(markdown).not.toContain(uploadedSet.file.storageKey);
	});

	it('leaves the prompt unchanged when the project has no custom set', () => {
		expect(renderToMarkdown(SystemPrompt({}))).not.toContain('## Map boundaries');
	});
});

describe('SystemPrompt display_map rules', () => {
	it('includes the display_map rule by default', () => {
		expect(renderToMarkdown(SystemPrompt({}))).toContain('display_map');
	});

	it('omits the display_map rule when the run excludes the tool', () => {
		expect(renderToMarkdown(SystemPrompt({ toolNames: ['execute_sql', 'display_chart'] }))).not.toContain(
			'display_map',
		);
	});
});

describe('SystemPrompt personal skills', () => {
	const personalSkills = [{ name: 'my-orders', description: 'My weekly orders.', body: 'Completed orders only.' }];

	it('lists each personal skill by name and description and points to load_skill', () => {
		const markdown = renderToMarkdown(SystemPrompt({ personalSkills }));

		expect(markdown).toContain('Personal Skills');
		expect(markdown).toContain('**my-orders** — My weekly orders.');
		expect(markdown).toContain('**load_skill**');
		expect(markdown).not.toContain('Completed orders only.');
	});

	it('omits the section when the run has no load_skill tool, since personal skills have no file to read', () => {
		const markdown = renderToMarkdown(SystemPrompt({ personalSkills, toolNames: ['read'] }));

		expect(markdown).not.toContain('Personal Skills');
	});
});

describe('SystemPrompt cacheable prefix ordering', () => {
	it('places mutable per-user sections after shared static rules and preloaded skills', () => {
		const markdown = renderToMarkdown(
			SystemPrompt({
				timezone: 'America/New_York',
				userRules: 'UNIQUE_PROJECT_RULE',
				preloadedSkills: [
					{
						name: 'finance',
						description: 'Finance',
						location: '/agent/skills/finance.md',
						content: 'UNIQUE_PRELOADED',
					},
				],
				trustedStories: [
					{
						id: 's1',
						title: 'UNIQUE_STORY',
						author: 'Alice',
						format: 'classic',
						pinned: true,
						certified: true,
						updatedAt: '2026-03-01',
					},
				],
				personalSkills: [{ name: 'my-skill', description: 'UNIQUE_PERSONAL_SKILL', body: 'body' }],
				sandboxSecrets: [{ name: 'UNIQUE_SECRET', description: 'Secret' }],
				memories: [{ id: 'm1', content: 'UNIQUE_MEMORY', category: 'global_rule' } as never],
			}),
		);

		const lastStaticIdx = Math.max(markdown.indexOf('UNIQUE_PROJECT_RULE'), markdown.indexOf('UNIQUE_PRELOADED'));
		expect(lastStaticIdx).toBeGreaterThan(0);
		expect(markdown.indexOf("Today's date is")).toBeGreaterThan(lastStaticIdx);
		expect(markdown.indexOf('UNIQUE_STORY')).toBeGreaterThan(lastStaticIdx);
		expect(markdown.indexOf('UNIQUE_PERSONAL_SKILL')).toBeGreaterThan(lastStaticIdx);
		expect(markdown.indexOf('UNIQUE_SECRET')).toBeGreaterThan(lastStaticIdx);
		expect(markdown.indexOf('UNIQUE_MEMORY')).toBeGreaterThan(lastStaticIdx);
	});
});
