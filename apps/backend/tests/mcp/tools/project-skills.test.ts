import { Client } from '@modelcontextprotocol/client';
import { SkillsClient } from '@modelcontextprotocol/client/ext/skills';
import { InMemoryTransport, McpServer } from '@modelcontextprotocol/server';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs';
import { tmpdir } from 'os';
import { join } from 'path';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	projectPath: '',
	buildMcpToolContext: vi.fn(),
}));

vi.mock('fs', async (importOriginal) => {
	const actual = await importOriginal<typeof import('fs')>();
	return { ...actual, watch: vi.fn(() => ({ close: vi.fn() })) };
});
vi.mock('../../../src/db/db', () => ({ db: {} }));
vi.mock('../../../src/queries/mcp-endpoint.queries', () => ({
	insertMcpCallLog: vi.fn().mockResolvedValue(undefined),
}));
vi.mock('../../../src/queries/project.queries', () => ({
	retrieveProjectById: vi.fn(async (projectId: string) => ({ id: projectId, path: mocks.projectPath })),
}));
vi.mock('../../../src/services/agent', () => ({ buildMcpToolContext: mocks.buildMcpToolContext }));
vi.mock('../../../src/utils/logger', () => import('../../helpers/logger-mock'));

import type { McpContext } from '../../../src/mcp/logging';
import { attachProjectSkills, registerProjectSkillTools } from '../../../src/mcp/tools/project-skills';
import { skillService } from '../../../src/services/skill';
import type {
	ResolvedFilesContextAccess,
	ResolvedSkillsAccess,
} from '../../../src/services/user-group-context-access.service';
import type { McpEndpointSettings } from '../../../src/types/mcp-endpoint';
import { createToolContext } from '../../helpers/tool-context';

const PROJECT_ID = 'mcp-project-skills';
const NOT_FOUND = "There is no skill called '%s'. Call `list_nao_skills` to see the available ones.";
const connections: Array<{ client: Client; server: McpServer }> = [];
let projectRoot: string;

beforeAll(async () => {
	projectRoot = mkdtempSync(join(tmpdir(), 'nao-mcp-project-skills-'));
	const skillsFolder = join(projectRoot, 'agent', 'skills');
	mkdirSync(skillsFolder, { recursive: true });
	writeFileSync(
		join(skillsFolder, 'revenue.md'),
		'---\nname: revenue\ndescription: How to compute revenue.\n---\n\nAlways use net revenue.\n',
	);
	writeFileSync(
		join(skillsFolder, 'churn.md'),
		'---\nname: churn\ndescription: How to compute churn.\n---\n\nCount a customer once.\n',
	);
	writeFileSync(
		join(skillsFolder, 'weekly-orders.md'),
		'---\nname: Weekly Orders\ndescription: How to count weekly orders.\n---\n\nUse the order date.\n',
	);
	writeFileSync(
		join(skillsFolder, 'orders.md'),
		'---\nname: weekly-orders\ndescription: How to count orders.\n---\n\nCount paid orders.\n',
	);
	writeFileSync(join(skillsFolder, 'sales.md'), '---\nname: 売上\ndescription: How to compute sales.\n---\n\nNet.\n');
	writeFileSync(join(skillsFolder, 'draft.md'), '---\nname: draft\n---\n\nNot ready.\n');
	writeFileSync(
		join(skillsFolder, 'broken.md'),
		'---\nname: broken\ndescription: [mcp project skills unclosed\n---\n\nBody\n',
	);
	mocks.projectPath = projectRoot;
	await skillService.initializeSkills(PROJECT_ID);
});

afterAll(() => {
	rmSync(projectRoot, { recursive: true, force: true });
});

beforeEach(() => {
	mockAccess({ skillsAccess: { mode: 'all' } });
});

afterEach(async () => {
	await Promise.all(connections.splice(0).map(({ client, server }) => Promise.all([client.close(), server.close()])));
	vi.clearAllMocks();
});

describe('MCP list_nao_skills', () => {
	it('lists the project skills with their descriptions, skipping skills that failed to load', async () => {
		expect(skillService.getSkillLoadErrors(PROJECT_ID)).toHaveLength(1);

		const result = await callTool('list_nao_skills', {});

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toEqual({
			skills: expect.arrayContaining([
				{ name: 'revenue', description: 'How to compute revenue.' },
				{ name: 'churn', description: 'How to compute churn.' },
				{ name: 'Weekly Orders', description: 'How to count weekly orders.' },
				{ name: 'weekly-orders', description: 'How to count orders.' },
				{ name: '売上', description: 'How to compute sales.' },
				{ name: 'draft', description: '' },
			]),
		});
		expect((result.structuredContent as { skills: unknown[] }).skills).toHaveLength(6);
	});

	it('lists only the skills granted to the caller', async () => {
		mockAccess({ skillsAccess: restrictedSkills(['revenue']) });

		const result = await callTool('list_nao_skills', {});

		expect(result.structuredContent).toEqual({
			skills: [{ name: 'revenue', description: 'How to compute revenue.' }],
		});
	});

	it('does not list a granted skill whose file the caller may not read', async () => {
		mockAccess({ skillsAccess: { mode: 'all' }, filesContextAccess: docsOnlyFiles() });

		const result = await callTool('list_nao_skills', {});

		expect(result.structuredContent).toEqual({ skills: [] });
	});
});

describe('MCP project skill tools with the context layer mode off', () => {
	it.each([
		['list_nao_skills', {}],
		['get_nao_skill', { name: 'revenue' }],
	])('refuses %s', async (name, args) => {
		const result = await callTool(name, args, { contextLayerModeEnabled: false });

		expect(result.isError).toBe(true);
		expect(result.content).toEqual([
			{
				type: 'text',
				text: `Tool \`${name}\` is unavailable. Reason: its MCP mode is disabled by your administrator. Action: ask an administrator to enable the required mode or use a tool from an enabled mode.`,
			},
		]);
		expect(mocks.buildMcpToolContext).not.toHaveBeenCalled();
	});
});

describe('MCP get_nao_skill', () => {
	it('returns the instructions without the frontmatter', async () => {
		const result = await callTool('get_nao_skill', { name: 'revenue' });

		expect(result.isError).toBeFalsy();
		expect(result.structuredContent).toEqual({
			name: 'revenue',
			description: 'How to compute revenue.',
			instructions: 'Always use net revenue.',
		});
	});

	it('answers a skill that is not granted exactly like an unknown name', async () => {
		mockAccess({ skillsAccess: restrictedSkills(['revenue']) });

		const notGranted = await callTool('get_nao_skill', { name: 'churn' });
		const unknown = await callTool('get_nao_skill', { name: 'nope' });

		expect(notGranted.isError).toBe(true);
		expect(notGranted.content).toEqual([{ type: 'text', text: NOT_FOUND.replace('%s', 'churn') }]);
		expect(unknown.content).toEqual([{ type: 'text', text: NOT_FOUND.replace('%s', 'nope') }]);
	});

	it('answers a granted skill whose file is not readable like an unknown name', async () => {
		mockAccess({ skillsAccess: { mode: 'all' }, filesContextAccess: docsOnlyFiles() });

		const result = await callTool('get_nao_skill', { name: 'revenue' });

		expect(result.isError).toBe(true);
		expect(result.content).toEqual([{ type: 'text', text: NOT_FOUND.replace('%s', 'revenue') }]);
	});

	it('answers a skill that failed to load like an unknown name', async () => {
		const result = await callTool('get_nao_skill', { name: 'broken' });

		expect(result.isError).toBe(true);
		expect(result.content).toEqual([{ type: 'text', text: NOT_FOUND.replace('%s', 'broken') }]);
	});
});

describe('MCP skills extension', () => {
	it('serves each skill under its own slug, leaving out the skills the extension rejects', async () => {
		const skills = await connectSkillsClient();

		const { skills: entries } = await skills.list();

		expect(skills.supported).toBe(true);
		expect(entries.map((entry) => [entry.uri, entry.frontmatter.description]).sort()).toEqual([
			['skill://churn/SKILL.md', 'How to compute churn.'],
			['skill://revenue/SKILL.md', 'How to compute revenue.'],
			[expect.stringMatching(/^skill:\/\/skill-[0-9a-f]{8}\/SKILL\.md$/), 'How to compute sales.'],
			[expect.stringMatching(/^skill:\/\/weekly-orders-[0-9a-f]{8}\/SKILL\.md$/), 'How to count weekly orders.'],
			['skill://weekly-orders/SKILL.md', 'How to count orders.'],
		]);
	});

	it('reads a skill, verified against its listed digest', async () => {
		const skills = await connectSkillsClient();
		const { skills: entries } = await skills.list();
		const skill = entries.find((entry) => entry.frontmatter.description === 'How to count weekly orders.');

		const file = await skills.read(skill!);

		expect(file.verified).toBe(true);
		expect(file.frontmatter).toEqual({ name: skill!.frontmatter.name, description: 'How to count weekly orders.' });
		expect(file.body?.trim()).toBe('Use the order date.');
	});

	it.each([
		['not granted', { skillsAccess: restrictedSkills(['revenue']) }, ['skill://revenue/SKILL.md']],
		['not readable', { skillsAccess: { mode: 'all' as const }, filesContextAccess: docsOnlyFiles() }, []],
	])('hides skills whose file is %s', async (_case, access, expectedUris) => {
		mockAccess(access);
		const skills = await connectSkillsClient();

		const { skills: entries } = await skills.list();

		expect(entries.map((entry) => entry.uri)).toEqual(expectedUris);
		await expect(skills.get('skill://churn/SKILL.md')).rejects.toThrow();
	});
});

function mockAccess(overrides: {
	skillsAccess: ResolvedSkillsAccess;
	filesContextAccess?: ResolvedFilesContextAccess;
}): void {
	mocks.buildMcpToolContext.mockResolvedValue(createToolContext({ projectId: PROJECT_ID, ...overrides }));
}

function restrictedSkills(skills: string[]): ResolvedSkillsAccess {
	return { mode: 'restricted', skills, grantedFiles: skills.map((skill) => `agent/skills/${skill}.md`) };
}

function docsOnlyFiles(): ResolvedFilesContextAccess {
	return { enforced: true, access: { mode: 'restricted', grants: [{ kind: 'folder', path: 'docs' }] } };
}

async function callTool(name: string, args: Record<string, unknown>, settings: Partial<McpEndpointSettings> = {}) {
	const client = await connect((server) => registerProjectSkillTools(server, mcpContext(settings)));
	return client.callTool({ name, arguments: args });
}

async function connectSkillsClient(): Promise<SkillsClient> {
	return new SkillsClient(await connect((server) => attachProjectSkills(server, mcpContext())));
}

async function connect(register: (server: McpServer) => void): Promise<Client> {
	const server = new McpServer({ name: 'test', version: '0.0.0' }, { capabilities: { resources: {} } });
	register(server);
	const client = new Client({ name: 'test-client', version: '0.0.0' });
	const [clientTransport, serverTransport] = InMemoryTransport.createLinkedPair();
	await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
	connections.push({ client, server });
	return client;
}

function mcpContext(settings: Partial<McpEndpointSettings> = {}): McpContext {
	return {
		userId: 'user-1',
		projectId: PROJECT_ID,
		role: 'user',
		settings: { enabled: true, subAgentModeEnabled: false, contextLayerModeEnabled: true, ...settings },
		chartDataMode: false,
		storyCreationEnabled: false,
		customStoryCreationEnabled: false,
	};
}
