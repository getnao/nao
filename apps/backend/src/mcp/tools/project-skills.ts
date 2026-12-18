import { createHash } from 'node:crypto';

import type { McpServer } from '@modelcontextprotocol/server';
import {
	type Skill as SkillEntry,
	SkillCatalogError,
	skillEntry,
	SkillsExtension,
	type SkillSource,
} from '@modelcontextprotocol/server/ext/skills';
import { z } from 'zod';

import { buildMcpToolContext } from '../../services/agent';
import { isProjectSkillAllowed } from '../../services/project-skill-access.service';
import { type Skill, skillService } from '../../services/skill';
import type { McpToolContext } from '../../types/tools';
import { logger } from '../../utils/logger';
import type { McpContext } from '../logging';
import { jsonToolResult, READ_ONLY_CLOSED_WORLD_TOOL, registerMcpTool } from './register-mcp-tool';

const LIST_NAO_SKILLS_DESCRIPTION =
	'List the project skills you can use in nao: instructions the team wrote for recurring data questions, ' +
	'with when each one applies.\n\n' +
	'USE WHEN: before answering a data question, to check whether the team has a skill for it. ' +
	'Then call `get_nao_skill` with its name and follow the instructions.';

const GET_NAO_SKILL_DESCRIPTION =
	'Get the full instructions of one project skill in nao: definitions, steps and answer format.\n\n' +
	'USE WHEN: `list_nao_skills` shows a skill whose description matches the question. ' +
	'Call `list_nao_skills` first to find the name.';

const SKILL_SUMMARY_SCHEMA = z.object({
	name: z.string(),
	description: z.string().describe('When the skill applies.'),
});

/** Serves the project skills through the MCP skills extension, so hosts that support it load them natively. */
export function attachProjectSkills(server: McpServer, ctx: McpContext): void {
	new SkillsExtension({ source: projectSkillSource(ctx) }).attach(server);
}

/** The tool fallback for hosts that do not support the MCP skills extension. */
export function registerProjectSkillTools(server: McpServer, ctx: McpContext): void {
	registerListNaoSkills(server, ctx);
	registerGetNaoSkill(server, ctx);
}

function registerListNaoSkills(server: McpServer, ctx: McpContext): void {
	registerMcpTool(server, ctx, {
		name: 'list_nao_skills',
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		title: 'List Project Skills',
		description: LIST_NAO_SKILLS_DESCRIPTION,
		inputSchema: {},
		outputSchema: { skills: z.array(SKILL_SUMMARY_SCHEMA) },
		handler: async () => {
			const skills = await listAllowedSkills(ctx);
			return jsonToolResult({ skills: skills.map(({ name, description }) => ({ name, description })) });
		},
	});
}

function registerGetNaoSkill(server: McpServer, ctx: McpContext): void {
	registerMcpTool(server, ctx, {
		name: 'get_nao_skill',
		annotations: READ_ONLY_CLOSED_WORLD_TOOL,
		title: 'Get Project Skill',
		description: GET_NAO_SKILL_DESCRIPTION,
		inputSchema: { name: z.string().trim().min(1).max(200).describe('A skill name from `list_nao_skills`.') },
		outputSchema: { ...SKILL_SUMMARY_SCHEMA.shape, instructions: z.string() },
		errorMessage: () => 'get_nao_skill failed. Please try again.',
		handler: async ({ name }) => {
			const context = await buildSkillAccessContext(ctx);
			const skill = skillService.getSkill(ctx.projectId, name);
			const instructions =
				skill && isProjectSkillAllowed(skill, context)
					? skillService.getSkillBody(ctx.projectId, skill.name)
					: null;
			if (!skill || !instructions) {
				return unknownSkillResult(name);
			}
			return jsonToolResult({ name: skill.name, description: skill.description, instructions });
		},
	});
}

interface PublishedSkill {
	entry: SkillEntry;
	markdown: string;
}

function projectSkillSource(ctx: McpContext): SkillSource {
	return {
		list: async () => ({ skills: (await publishSkills(ctx)).map(({ entry }) => entry) }),
		get: async (uri) => (await findPublishedSkill(ctx, uri))?.entry,
		read: async (uri) => {
			const skill = await findPublishedSkill(ctx, uri);
			return skill ? { text: skill.markdown, mimeType: 'text/markdown' } : undefined;
		},
	};
}

async function findPublishedSkill(ctx: McpContext, uri: string): Promise<PublishedSkill | undefined> {
	return (await publishSkills(ctx)).find(({ entry }) => entry.uri === uri);
}

async function publishSkills(ctx: McpContext): Promise<PublishedSkill[]> {
	const skills = await listAllowedSkills(ctx);
	const projectSkills = skillService.getSkills(ctx.projectId);
	const published = await Promise.all(
		skills.map((skill) => publishSkill(ctx.projectId, skill, publishedSkillName(skill, projectSkills))),
	);
	return published.filter((skill) => skill !== null);
}

/**
 * The extension wants a `SKILL.md` whose frontmatter name is a lowercase slug matching its folder,
 * so the frontmatter is rewritten from the parsed skill and a skill it still rejects is left out.
 */
async function publishSkill(projectId: string, skill: Skill, name: string): Promise<PublishedSkill | null> {
	const body = skillService.getSkillBody(projectId, skill.name);
	if (!body) {
		return null;
	}

	const markdown = `---\nname: ${name}\ndescription: ${JSON.stringify(skill.description)}\n---\n\n${body}\n`;
	try {
		return { entry: await skillEntry(name, { 'SKILL.md': markdown }), markdown };
	} catch (error) {
		if (!SkillCatalogError.isInstance(error)) {
			throw error;
		}
		const problems = error.problems.map((problem) => problem.message).join('; ');
		logger.warn(`MCP: project skill '${skill.name}' is not served as an MCP skill: ${problems}`, {
			source: 'tool',
		});
		return null;
	}
}

/**
 * Names come from every project skill, so a skill keeps its address whoever asks. A name that is already a slug
 * keeps it; a rewritten name whose slug is empty or shared gets a suffix hashed from the original name.
 */
function publishedSkillName(skill: Skill, projectSkills: Skill[]): string {
	const slug = toSkillSlug(skill.name);
	if (slug === skill.name) {
		return slug;
	}

	const isShared = projectSkills.some((other) => other.name !== skill.name && toSkillSlug(other.name) === slug);
	return slug && !isShared ? slug : withNameHash(slug, skill.name);
}

function withNameHash(slug: string, name: string): string {
	const hash = createHash('sha256').update(name).digest('hex').slice(0, 8);
	return `${(slug || 'skill').slice(0, 55).replace(/-+$/, '')}-${hash}`;
}

function toSkillSlug(name: string): string {
	return name
		.toLowerCase()
		.replace(/[^a-z0-9]+/g, '-')
		.replace(/^-+|-+$/g, '')
		.slice(0, 64)
		.replace(/-+$/, '');
}

async function listAllowedSkills(ctx: McpContext): Promise<Skill[]> {
	const context = await buildSkillAccessContext(ctx);
	return skillService.getSkills(ctx.projectId).filter((skill) => isProjectSkillAllowed(skill, context));
}

async function buildSkillAccessContext(ctx: McpContext): Promise<McpToolContext> {
	const [context] = await Promise.all([
		buildMcpToolContext({ projectId: ctx.projectId, userId: ctx.userId }),
		skillService.initializeSkills(ctx.projectId),
	]);
	return context;
}

function unknownSkillResult(name: string) {
	return {
		content: [
			{
				type: 'text' as const,
				text: `There is no skill called '${name}'. Call \`list_nao_skills\` to see the available ones.`,
			},
		],
		isError: true,
	};
}
