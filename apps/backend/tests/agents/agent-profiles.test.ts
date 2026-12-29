import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	assertProjectCloudBillingAccess: vi.fn(),
	getAutomationRunAdminModeByChatId: vi.fn(),
	getChatProjectId: vi.fn(),
	getUserRoleInProject: vi.fn(),
	isOnboardingChat: vi.fn(),
}));

vi.mock('../../src/queries/automation.queries', () => ({
	getAutomationRunAdminModeByChatId: mocks.getAutomationRunAdminModeByChatId,
}));
vi.mock('../../src/queries/chat.queries', () => ({
	getChatProjectId: mocks.getChatProjectId,
	isOnboardingChat: mocks.isOnboardingChat,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: mocks.assertProjectCloudBillingAccess,
}));

import { adminAgent } from '../../src/agents/profiles/admin';
import { analyticsAgent } from '../../src/agents/profiles/analytics';
import { automationAgent } from '../../src/agents/profiles/automation';
import { automationEditorAgent } from '../../src/agents/profiles/automation-editor';
import { contextEditorAgent } from '../../src/agents/profiles/context-editor';
import { exampleAgent } from '../../src/agents/profiles/example';
import { messagingAgent } from '../../src/agents/profiles/messaging';
import { testRunAgent } from '../../src/agents/profiles/test-run';
import { SystemPrompt } from '../../src/components/ai/system-prompt';
import { env } from '../../src/env';
import { renderToMarkdown } from '../../src/lib/markdown';
import type { AgentToolsContext } from '../../src/services/agent';
import { authorizeAgentRun } from '../../src/services/agent-run';
import type { AgentRequest } from '../../src/types/chat';

describe('agent profiles', () => {
	const initialAdminMode = env.ADMIN_MODE_ENABLED;

	afterEach(() => {
		env.ADMIN_MODE_ENABLED = initialAdminMode;
	});

	beforeEach(() => {
		env.ADMIN_MODE_ENABLED = true;
		mocks.assertProjectCloudBillingAccess.mockReset().mockResolvedValue(undefined);
		mocks.getAutomationRunAdminModeByChatId.mockReset().mockResolvedValue(null);
		mocks.getChatProjectId.mockReset().mockResolvedValue('project-1');
		mocks.getUserRoleInProject.mockReset();
		mocks.isOnboardingChat.mockReset().mockResolvedValue(false);
	});

	it.each([
		{ role: 'admin', adminMode: true, profile: adminAgent },
		{ role: 'context_admin', adminMode: true, profile: adminAgent },
		{ role: 'user', adminMode: true, profile: analyticsAgent },
		{ role: 'admin', adminMode: false, profile: analyticsAgent },
	] as const)(
		'gives a project $role with adminMode $adminMode the right agent',
		async ({ role, adminMode, profile }) => {
			mocks.getUserRoleInProject.mockResolvedValue(role);

			const run = await authorizeAgentRun({
				userId: 'user-1',
				currentProject: { id: 'project-1' } as never,
				body: { message: { text: 'Hello' }, mode: 'default', adminMode } as AgentRequest,
			});

			expect(run.profile).toBe(profile);
		},
	);

	it.each([
		{ runAdminMode: true, requestedAdminMode: false, role: 'admin', profile: adminAgent },
		{ runAdminMode: false, requestedAdminMode: true, role: 'admin', profile: analyticsAgent },
	] as const)(
		'keeps an automation run on its snapshotted agent profile',
		async ({ runAdminMode, requestedAdminMode, role, profile }) => {
			mocks.getAutomationRunAdminModeByChatId.mockResolvedValue(runAdminMode);
			mocks.getUserRoleInProject.mockResolvedValue(role);

			const run = await authorizeAgentRun({
				userId: 'user-1',
				currentProject: { id: 'project-1' } as never,
				body: {
					chatId: 'automation-run-chat',
					message: { text: 'Tell me more' },
					mode: 'default',
					adminMode: requestedAdminMode,
				} as AgentRequest,
			});

			expect(run.profile).toBe(profile);
		},
	);

	it.each([
		{ chatId: undefined, adminMode: true },
		{ chatId: 'automation-run-chat', adminMode: false },
		{ chatId: undefined, adminMode: true, automationDraft: { adminMode: true } },
	])('refuses admin-mode messages when admin mode is turned off (%j)', async (request) => {
		env.ADMIN_MODE_ENABLED = false;
		mocks.getUserRoleInProject.mockResolvedValue('admin');
		if (request.chatId) {
			mocks.getAutomationRunAdminModeByChatId.mockResolvedValue(true);
		}

		await expect(
			authorizeAgentRun({
				userId: 'user-1',
				currentProject: { id: 'project-1' } as never,
				body: { message: { text: 'Hello' }, mode: 'default', ...request } as AgentRequest,
			}),
		).rejects.toThrow('Admin mode is turned off');
	});

	it('rejects an admin-mode run follow-up when the user can no longer use admin mode', async () => {
		mocks.getAutomationRunAdminModeByChatId.mockResolvedValue(true);
		mocks.getUserRoleInProject.mockResolvedValue('user');

		await expect(
			authorizeAgentRun({
				userId: 'user-1',
				currentProject: { id: 'project-1' } as never,
				body: {
					chatId: 'automation-run-chat',
					message: { text: 'Tell me more' },
					mode: 'default',
				} as AgentRequest,
			}),
		).rejects.toMatchObject({ code: 403 });
	});

	it('runs admin-mode automations against the app database with their delivery tools', async () => {
		const deliveryTool = { execute: vi.fn() };
		const profile = automationAgent(
			{ adminMode: true, mcpEnabled: false, mcpServers: null },
			{ send_automation_email: deliveryTool },
		);
		const tools = await profile.tools({ agentSettings: null } as AgentToolsContext);

		expect(profile).toMatchObject({
			source: 'automation',
			queriesAppDatabase: true,
			supportsCustomCharts: false,
			maxSteps: 20,
			usageCategory: 'automation',
		});
		expect(profile.systemPrompt).toBe(adminAgent.systemPrompt);
		expect(tools).toHaveProperty('execute_sql');
		expect(tools).toHaveProperty('display_chart');
		expect(tools).toHaveProperty('send_automation_email', deliveryTool);
		expect(tools).not.toHaveProperty('read');
		expect(tools).not.toHaveProperty('suggest_follow_ups');
	});

	it('keeps regular automations on the analytics profile', () => {
		const profile = automationAgent(
			{ adminMode: false, mcpEnabled: false, mcpServers: null },
			{ send_automation_email: {} },
		);

		expect(profile).toMatchObject({
			source: 'automation',
			mcpServers: null,
			supportsCustomCharts: false,
			maxSteps: 20,
			usageCategory: 'automation',
		});
		expect(profile.queriesAppDatabase).toBeUndefined();
		expect(profile.systemPrompt).toBeUndefined();
	});

	it('keeps automation editing tools when the draft uses admin mode', async () => {
		const profile = automationEditorAgent({
			draft: {
				title: 'Usage report',
				prompt: 'Summarize usage.',
				cron: '0 9 * * 1',
				adminMode: true,
				webhookEnabled: false,
				eventTriggers: {},
				mcpEnabled: false,
				integrations: {},
			},
			adminMode: true,
			automation: null,
			canUseChatFeedback: true,
			userRole: 'admin',
		});
		const tools = await profile.tools({ agentSettings: null } as AgentToolsContext);
		const systemPrompt = await profile.systemPrompt?.({ timezone: 'UTC', chat: {} as never });

		expect(profile).toMatchObject({ source: 'automationEditor', queriesAppDatabase: true });
		expect(systemPrompt).toContain('You are nao in **admin mode**');
		expect(systemPrompt).toContain('Call `get_automation` before changing anything');
		expect(profile.promptAppendix).toBeUndefined();
		expect(tools).toHaveProperty('execute_sql');
		expect(tools).toHaveProperty('update_automation');
		expect(tools).not.toHaveProperty('read');
	});

	it('rejects admin-mode automation editing for regular users', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('user');

		await expect(
			authorizeAgentRun({
				userId: 'user-1',
				currentProject: { id: 'project-1' } as never,
				body: {
					message: { text: 'Help me edit this automation' },
					mode: 'default',
					automationDraft: { adminMode: true },
				} as AgentRequest,
			}),
		).rejects.toMatchObject({ code: 403 });
	});

	it('keeps the example agent to the Jaffle Shop data on top of the analytics agent', () => {
		expect(exampleAgent.tools).toBe(analyticsAgent.tools);
		expect(exampleAgent.promptAppendix).toContain(
			'Only answer analytical questions about the Jaffle Shop database',
		);
		expect(exampleAgent.promptAppendix).toContain('Analyze files attached by the user');
		expect(exampleAgent.promptAppendix).toContain('Respond naturally to greetings');
		expect(analyticsAgent.promptAppendix).toBeUndefined();
	});

	it.each(['clarification', 'suggest_follow_ups', 'story'])('leaves %s out of nao test runs', async (toolName) => {
		const context = { agentSettings: null, toolContext: { userGroupFeatures: [] } } as unknown as AgentToolsContext;

		expect(await analyticsAgent.tools(context)).toHaveProperty(toolName);
		expect(await testRunAgent.tools(context)).not.toHaveProperty(toolName);
		expect(testRunAgent.usageCategory).toBe('test');
	});

	it('keeps the query and chart tools in nao test runs', async () => {
		const context = { agentSettings: null, toolContext: { userGroupFeatures: [] } } as unknown as AgentToolsContext;

		const tools = await testRunAgent.tools(context);

		expect(tools).toHaveProperty('execute_sql');
		expect(tools).toHaveProperty('display_chart');
		expect(tools).not.toHaveProperty('write');
		expect(tools).not.toHaveProperty('str_replace');
	});

	it('keeps the published RULES.md and the user memories out of the Context Hub agent prompt', () => {
		const profile = contextEditorAgent({
			editor: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
			shown: { type: 'overview' },
		});

		expect(profile).toMatchObject({ source: 'contextEditor', excludesUserRules: true, excludesMemories: true });
		expect(profile.promptAppendix).toContain('is not part of your instructions here');
		expect(analyticsAgent.excludesUserRules).toBeUndefined();
	});

	it.each([
		{ isEnabled: true, label: 'gives' },
		{ isEnabled: false, label: 'keeps out' },
	])('$label the Context Hub agent the recommendations when they are enabled: $isEnabled', async ({ isEnabled }) => {
		const wasEnabled = env.CONTEXT_RECOMMENDATIONS_ENABLED;
		env.CONTEXT_RECOMMENDATIONS_ENABLED = isEnabled;
		try {
			const profile = contextEditorAgent({
				editor: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
				shown: { type: 'overview' },
			});
			const context = {
				agentSettings: null,
				toolContext: { userGroupFeatures: [] },
			} as unknown as AgentToolsContext;
			const tools = await profile.tools(context);

			expect(tools).toHaveProperty('edit_context_file');
			expect('apply_recommendation' in tools).toBe(isEnabled);
			expect(profile.promptAppendix?.includes('list_recommendations')).toBe(isEnabled);
		} finally {
			env.CONTEXT_RECOMMENDATIONS_ENABLED = wasEnabled;
		}
	});

	it('introduces the Context Hub agent as the context editor instead of the data analyst', () => {
		const profile = contextEditorAgent({
			editor: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
			shown: { type: 'overview' },
		});

		const prompt = renderToMarkdown(SystemPrompt({ role: profile.role }));

		expect(prompt).toContain('You are nao, the context editor of the Context Hub');
		expect(prompt).not.toContain('expert AI data analyst');
		expect(renderToMarkdown(SystemPrompt({}))).toContain('expert AI data analyst');
	});

	it('teaches only the Context Hub agent to link context files', () => {
		const profile = contextEditorAgent({
			editor: { id: 'user-1', name: 'Ada', email: 'ada@example.com' },
			shown: { type: 'overview' },
		});

		expect(profile.promptAppendix).toContain('<context-file path="docs/glossary.md" lines="4-8">');
		expect(renderToMarkdown(SystemPrompt({}))).not.toContain('<context-file');
	});

	it('adapts the analytics agent to the chat app it answers in', () => {
		expect(messagingAgent('slack')).toMatchObject({
			source: 'slack',
			messagingProvider: 'slack',
			supportsCustomCharts: false,
		});
	});
});
