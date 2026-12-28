import { LOCAL_DATABASE_ID } from '@nao/shared/tools';
import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/dbt-charts.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/dbt-charts.service')>()),
	readBoardGuide: async (page: string) => `The ${page} page of the dbt Charts guide.`,
}));

import { findInternalSkill, internalSkillNames, listInternalSkills } from '../../src/agents/skills';
import loadSkillTool from '../../src/agents/tools/load-skill';
import type { ToolContext } from '../../src/types/tools';
import { createToolContext, executeTool } from '../helpers/tool-context';

const bodyOf = (name: string, canRunSandbox: boolean): string => {
	return findInternalSkill(name)!.body({ canRunSandbox, canDrawBoards: true }) as string;
};

/** A run with no agent settings has no sandbox, which is what the tool has to assume here. */
const runLoadSkill = async (name: string, run: Partial<ToolContext> = {}): Promise<{ name: string; body: string }> => {
	const context = createToolContext({ agentSettings: null, ...run });
	return (await executeTool(loadSkillTool, { name }, context)) as { name: string; body: string };
};

describe('internal skill registry', () => {
	it('ships a skill for each file format the tools cannot simply read', () => {
		expect(internalSkillNames()).toEqual(expect.arrayContaining(['excel-handling', 'pdf-handling']));
	});

	it('gives every skill a name, a description saying when to load it, and a body either way', async () => {
		for (const skill of listInternalSkills()) {
			expect(skill.name).toMatch(/^[a-z0-9-]+$/);
			expect(skill.description.length).toBeGreaterThan(20);
			expect((await skill.body({ canRunSandbox: true, canDrawBoards: true })).length).toBeGreaterThan(100);
			expect((await skill.body({ canRunSandbox: false, canDrawBoards: true })).length).toBeGreaterThan(100);
		}
	});

	it('never mentions the sandbox in a run that has none', async () => {
		for (const skill of listInternalSkills()) {
			const body = await skill.body({ canRunSandbox: false, canDrawBoards: true });
			expect(body).not.toMatch(/sandbox|storage_files|save_files/i);
		}
	});

	it('serves the story-kit guide as a skill', () => {
		expect(bodyOf('custom-story-kit', false)).toContain('useStoryState("key", initial)');
	});

	it('gives inline pages their own guide, without the advice that only holds for stories', () => {
		const body = bodyOf('inline-page', false);
		expect(body).toContain('No <h1>');
		expect(body).toContain('**KpiCard**');
		expect(body).not.toContain('Title a story');
		expect(body).not.toContain('useStoryState');
	});

	it('keeps names unique, since the model addresses a skill by name', () => {
		expect(new Set(internalSkillNames()).size).toBe(internalSkillNames().length);
	});

	it('looks a skill up regardless of the casing and padding the model sends', () => {
		expect(findInternalSkill('  PDF-Handling ')?.name).toBe('pdf-handling');
	});

	it('does not resolve an unknown name', () => {
		expect(findInternalSkill('spreadsheets')).toBeUndefined();
	});
});

describe('load_skill tool', () => {
	it('returns the body of the requested skill', async () => {
		const output = await runLoadSkill('pdf-handling');

		expect(output.name).toBe('pdf-handling');
		expect(output.body).toContain('--- Page N ---');
	});

	it('leaves out the sandbox playbook when the run cannot run one', async () => {
		const output = await runLoadSkill('pdf-handling');

		expect(output.body).not.toContain('pdfplumber');
	});

	it('lists what is available when the name is wrong, so the model can correct itself', async () => {
		await expect(runLoadSkill('pdfs')).rejects.toThrow(/no skill called 'pdfs'.*pdf-handling/s);
	});
});

describe('the dbt Charts skill', () => {
	const DBT_CHARTS_ON: Partial<ToolContext> = { agentSettings: { dbtChartsEnabled: true } };
	const NO_BOARD_RUNS = [
		{ where: 'dbt Charts is turned off', run: {} },
		{
			where: 'raw SQL may not reach the warehouse',
			run: { ...DBT_CHARTS_ON, semanticLayerMode: 'exclusive' as const },
		},
	];

	it('puts the nao rules in front of the guide dbt Charts ships', async () => {
		const { body } = await runLoadSkill('dbt-charts', DBT_CHARTS_ON);

		expect(body).toMatch(/```dbt-charts[\s\S]*`source:` is the name of a nao database/);
		expect(body.endsWith('The chart page of the dbt Charts guide.')).toBe(true);
	});

	it('serves the other pages of the guide by name, without listing them', async () => {
		await expect(runLoadSkill('dbt-charts-styling', DBT_CHARTS_ON)).resolves.toMatchObject({
			body: 'The styling page of the dbt Charts guide.',
		});
		expect(internalSkillNames()).not.toContain('dbt-charts-styling');
	});

	it('names dbt Charts among the skills to load where a board renders', async () => {
		await expect(runLoadSkill('unknown', DBT_CHARTS_ON)).rejects.toThrow(/Available: .*dbt-charts/);
	});

	it.each(NO_BOARD_RUNS)('does not name dbt Charts among the skills to load where $where', async ({ run }) => {
		const error = await runLoadSkill('unknown', run).catch((caught: Error) => caught);

		expect(String(error)).toContain('pdf-handling');
		expect(String(error)).not.toContain('dbt-charts');
	});

	it.each(NO_BOARD_RUNS.flatMap((row) => ['dbt-charts', 'dbt-charts-styling'].map((name) => ({ ...row, name }))))(
		'says a board would not render instead of teaching $name where $where',
		async ({ name, run }) => {
			const { body } = await runLoadSkill(name, run);

			expect(body).toContain('would not render');
			expect(body).not.toContain('dbt Charts guide');
		},
	);
});

describe('the pdf skill', () => {
	it('warns against transcribing a table instead of parsing it', () => {
		expect(bodyOf('pdf-handling', false)).toMatch(/never silently transcribe/i);
	});

	it('names the sandbox inputs the agent has to use to reach the file', () => {
		const body = bodyOf('pdf-handling', true);

		expect(body).toContain('storage_files');
		expect(body).toContain('pdfplumber');
	});

	it('tells the agent to check the page count against what it actually read', () => {
		expect(bodyOf('pdf-handling', false)).toMatch(/page count/i);
	});

	it('only offers OCR where there is something to run it in', () => {
		expect(bodyOf('pdf-handling', true)).toMatch(/OCR as a last resort/);
		expect(bodyOf('pdf-handling', false)).not.toMatch(/OCR/);
	});
});

describe('the excel skill', () => {
	it('sends the agent to read first, since that is what lists the sheets', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toMatch(/\*\*read\*\* gives you instead is its outline/);
		expect(body).toMatch(/never infer them/i);
	});

	it('offers the local database, naming the reader and the sheet argument', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toContain('read_xlsx');
		expect(body).toContain(LOCAL_DATABASE_ID);
		expect(body).toMatch(/sheet = 'FY26'/);
	});

	it('warns about the header row rather than assuming row 1', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toMatch(/header is rarely row 1/i);
		expect(body).toContain('range');
	});

	it('warns about the traps that silently corrupt a total', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toMatch(/merged cells/i);
		expect(body).toMatch(/double counts/i);
	});

	it('gives a SQL way through a messy sheet when there is no sandbox', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toContain('header = false');
		expect(body).toContain('IGNORE NULLS');
		expect(body).toContain('empty_as_varchar');
	});

	it('adds pandas and openpyxl only when a sandbox can run them', () => {
		const withSandbox = bodyOf('excel-handling', true);

		expect(withSandbox).toContain('storage_files');
		expect(withSandbox).toContain('openpyxl');
		expect(withSandbox).toMatch(/data_only=True/);
	});

	it('says how to write a workbook back out, since write only saves text', () => {
		expect(bodyOf('excel-handling', true)).toContain('ExcelWriter');
		expect(bodyOf('excel-handling', true)).toContain('save_files');
	});

	it('promises a CSV instead of a workbook when nothing can build one', () => {
		const body = bodyOf('excel-handling', false);

		expect(body).toMatch(/do not promise a workbook you cannot write/);
		expect(body).not.toContain('ExcelWriter');
	});

	it('names what to ask for when the file is the older .xls format', () => {
		expect(bodyOf('excel-handling', false)).toMatch(/pre-2007 format/);
		expect(bodyOf('excel-handling', true)).toContain('xlrd');
	});
});
