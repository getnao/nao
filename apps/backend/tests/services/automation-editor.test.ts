import type { AutomationDraft } from '@nao/shared/automation-draft';
import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as EnvModule from '../../src/env';
import type * as ChatQueriesModule from '../../src/queries/chat.queries';

const mocks = vi.hoisted(() => ({
	assertProjectCloudBillingAccess: vi.fn(),
	assertUserGroupFeature: vi.fn(),
	getAutomation: vi.fn(),
	getAutomationById: vi.fn(),
	getAutomationRunAdminModeByChatId: vi.fn(),
	getAutomationRunHistory: vi.fn(),
	updateAutomation: vi.fn(),
	getChatProjectId: vi.fn(),
	getForkMetadata: vi.fn(),
	getServersStatus: vi.fn(),
	getUserRoleInProject: vi.fn(),
	isOnboardingChat: vi.fn(),
}));

vi.mock('../../src/env', async (importOriginal) => {
	const actual = await importOriginal<typeof EnvModule>();
	return { ...actual, env: { ...actual.env, AUTOMATIONS_ENABLED: true } };
});
vi.mock('../../src/queries/project.queries', () => ({ getUserRoleInProject: mocks.getUserRoleInProject }));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertProjectCloudBillingAccess: mocks.assertProjectCloudBillingAccess,
}));
vi.mock('../../src/services/user-group-feature-access.service', async (importOriginal) => ({
	...(await importOriginal<object>()),
	assertUserGroupFeature: mocks.assertUserGroupFeature,
}));
vi.mock('../../src/services/mcp', () => ({ mcpService: { getServersStatus: mocks.getServersStatus } }));
vi.mock('../../src/queries/automation.queries', () => ({
	getAutomation: mocks.getAutomation,
	getAutomationById: mocks.getAutomationById,
	getAutomationRunAdminModeByChatId: mocks.getAutomationRunAdminModeByChatId,
	getAutomationRunHistory: mocks.getAutomationRunHistory,
	updateAutomation: mocks.updateAutomation,
}));
vi.mock('../../src/queries/chat.queries', async (importOriginal) => ({
	...(await importOriginal<typeof ChatQueriesModule>()),
	getChatProjectId: mocks.getChatProjectId,
	getForkMetadata: mocks.getForkMetadata,
	isOnboardingChat: mocks.isOnboardingChat,
}));

import { analyticsAgent } from '../../src/agents/profiles/analytics';
import { authorizeAgentRun } from '../../src/services/agent-run';
import type { EditedAutomation } from '../../src/services/automation-editor.service';
import { buildAutomationDraftUpdate, createAutomationEditorTools } from '../../src/services/automation-editor-tools';
import type { AgentRequest } from '../../src/types/chat';

const DRAFT: AutomationDraft = {
	title: 'Weekly revenue',
	prompt: 'Summarize last week revenue by country.',
	cron: '',
	webhookEnabled: false,
	eventTriggers: {},
	mcpEnabled: false,
	integrations: { email: { enabled: true, recipients: ['me@example.com'] } },
};

const SAVED_AUTOMATION = {
	id: 'automation-1',
	userId: 'user-1',
	title: 'Weekly revenue',
	prompt: DRAFT.prompt,
	cron: '',
	scheduleDescription: null,
	modelProvider: null,
	modelId: null,
	llmConfigId: null,
	enabled: false,
	mcpEnabled: false,
	mcpServers: null,
	integrations: DRAFT.integrations,
	webhookEnabled: false,
	eventTriggers: {},
};

const EDITED_AUTOMATION: EditedAutomation = {
	id: 'automation-1',
	settings: {
		title: 'Weekly revenue',
		prompt: DRAFT.prompt,
		cron: '',
		enabled: false,
		mcpEnabled: false,
		integrations: DRAFT.integrations,
		webhookEnabled: false,
		eventTriggers: {},
	},
};

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function runTool(tools: Record<string, any>, name: string, input: Record<string, unknown> = {}) {
	return tools[name].execute(input, { experimental_context: {}, toolCallId: 'call-1', messages: [] });
}

describe('buildAutomationDraftUpdate', () => {
	it('keeps only the fields to change', () => {
		expect(buildAutomationDraftUpdate(DRAFT, { title: 'Daily revenue', webhook_enabled: true })).toEqual({
			title: 'Daily revenue',
			webhookEnabled: true,
		});
	});

	it('sets and removes the schedule', () => {
		expect(
			buildAutomationDraftUpdate(DRAFT, { schedule: { cron: '0 8 * * 1-5', description: 'Weekdays at 8am' } }),
		).toEqual({ cron: '0 8 * * 1-5', scheduleDescription: 'Weekdays at 8am' });
		expect(buildAutomationDraftUpdate(DRAFT, { remove_schedule: true })).toEqual({
			cron: '',
			scheduleDescription: '',
		});
	});

	it.each(['every monday', '0 0 8 * * 1', '99 8 * * 1'])('rejects the cron expression %j', (cron) => {
		expect(() => buildAutomationDraftUpdate(DRAFT, { schedule: { cron, description: 'Mondays' } })).toThrow(
			/cron expression/,
		);
	});

	it('rejects setting and removing the schedule at once', () => {
		expect(() =>
			buildAutomationDraftUpdate(DRAFT, {
				schedule: { cron: '0 8 * * 1', description: 'Mondays' },
				remove_schedule: true,
			}),
		).toThrow('not both');
	});

	it('keeps the current email recipients unless new ones are given', () => {
		expect(buildAutomationDraftUpdate(DRAFT, { email: { enabled: true, subject: 'Revenue' } })).toEqual({
			integrations: { email: { enabled: true, recipients: ['me@example.com'], subject: 'Revenue' } },
		});
	});

	it('rejects email delivery without valid recipients', () => {
		const withoutEmail = { ...DRAFT, integrations: {} };
		expect(() => buildAutomationDraftUpdate(withoutEmail, { email: { enabled: true } })).toThrow(
			'at least one recipient',
		);
		expect(() => buildAutomationDraftUpdate(DRAFT, { email: { enabled: true, recipients: ['nope'] } })).toThrow(
			'Invalid email recipients: nope.',
		);
	});

	it('validates and formats the Slack channels', () => {
		expect(
			buildAutomationDraftUpdate(DRAFT, { slack: { enabled: true, channels: ['#sales', 'C0123456789'] } }),
		).toEqual({ integrations: { slack: { enabled: true, channelId: '#sales, C0123456789' } } });
		expect(() =>
			buildAutomationDraftUpdate(DRAFT, { slack: { enabled: true, channels: ['sales team'] } }),
		).toThrow();
	});

	it('rejects an empty change', () => {
		expect(() => buildAutomationDraftUpdate(DRAFT, {})).toThrow('Nothing to change');
	});
});

describe('createAutomationEditorTools', () => {
	beforeEach(() => {
		mocks.getAutomationRunHistory.mockReset().mockResolvedValue([]);
	});

	it('reads the automation as changed earlier in the same run', async () => {
		const tools = createAutomationEditorTools({
			draft: DRAFT,
			automation: null,
			canUseChatFeedback: true,
			userRole: 'admin',
		});

		const before = await runTool(tools, 'get_automation');
		expect(before.missingBeforeSave).toEqual([
			'a trigger: a schedule, the webhook or a nao event (feedback, test run, recommendation run)',
		]);

		const result = await runTool(tools, 'update_automation', {
			schedule: { cron: '0 9 * * 1', description: 'Every Monday at 9am' },
		});
		expect(result.changedFields).toEqual(['schedule']);
		expect(result.update).toEqual({ cron: '0 9 * * 1', scheduleDescription: 'Every Monday at 9am' });

		const after = await runTool(tools, 'get_automation');
		expect(after.missingBeforeSave).toEqual([]);
		expect(after.schedule).toMatchObject({ cron: '0 9 * * 1', description: 'Every Monday at 9am' });
		expect(after.schedule.upcomingRuns).toHaveLength(3);
		expect(after.schedule.upcomingRuns[0]).toMatch(/^Monday/);
	});

	it('sets the feedback trigger, counting it as a trigger before saving', async () => {
		const tools = createAutomationEditorTools({
			draft: DRAFT,
			automation: null,
			canUseChatFeedback: true,
			userRole: 'admin',
		});

		const result = await runTool(tools, 'update_automation', { feedback_trigger: { enabled: true } });
		expect(result.changedFields).toEqual(['events']);
		expect(result.update).toEqual({
			eventTriggers: { feedback: { enabled: true, votes: ['down'], sources: ['chat', 'story'] } },
		});

		const after = await runTool(tools, 'get_automation');
		expect(after.naoEvents.feedback).toEqual({ votes: ['down'], sources: ['chat', 'story'] });
		expect(after.missingBeforeSave).toEqual([]);

		const removed = await runTool(tools, 'update_automation', { feedback_trigger: { enabled: false } });
		expect(removed.update).toEqual({ eventTriggers: {} });
	});

	it('keeps chat feedback to admins and context admins', () => {
		const update = { feedback_trigger: { enabled: true } };
		expect(buildAutomationDraftUpdate(DRAFT, update, { canUseChatFeedback: false })).toEqual({
			eventTriggers: { feedback: { enabled: true, votes: ['down'], sources: ['story'] } },
		});
		expect(() =>
			buildAutomationDraftUpdate(
				DRAFT,
				{ feedback_trigger: { enabled: true, sources: ['chat'] } },
				{ canUseChatFeedback: false },
			),
		).toThrow('Only admins and context admins');
	});

	it.each(['test_run', 'recommendation_run'] as const)(
		'sets the %s trigger next to the other nao events, failed runs by default',
		async (eventType) => {
			const draft: AutomationDraft = {
				...DRAFT,
				eventTriggers: { feedback: { enabled: true, votes: ['down'], sources: ['story'] } },
			};
			const { feedback } = draft.eventTriggers;
			const tools = createAutomationEditorTools({
				draft,
				automation: null,
				canUseChatFeedback: true,
				userRole: 'admin',
			});

			const result = await runTool(tools, 'update_automation', { [`${eventType}_trigger`]: { enabled: true } });
			expect(result.update).toEqual({
				eventTriggers: { feedback, [eventType]: { enabled: true, outcomes: ['failed'] } },
			});

			const changed = await runTool(tools, 'update_automation', {
				[`${eventType}_trigger`]: { enabled: true, outcomes: ['succeeded', 'failed'] },
			});
			expect(changed.automation.naoEvents[eventType]).toEqual({ outcomes: ['succeeded', 'failed'] });
			expect(() =>
				buildAutomationDraftUpdate(
					DRAFT,
					{ [`${eventType}_trigger`]: { enabled: true } },
					{ canUseChatFeedback: false },
				),
			).toThrow('Only admins and context admins');
		},
	);

	it('describes the MCP servers a run can use, with their tools and status', async () => {
		mocks.getServersStatus.mockResolvedValue([
			{
				name: 'monday',
				enabled: true,
				discovered: true,
				oauth: true,
				oauthConnected: true,
				specPath: '/agent/mcps/monday',
				tools: [
					{ name: 'create_item', description: 'Create an item on a board', enabled: true },
					{ name: 'delete_board', description: 'Delete a board', enabled: false },
				],
			},
			{
				name: 'linear',
				enabled: true,
				discovered: true,
				oauth: true,
				oauthConnected: false,
				specPath: '',
				tools: [],
			},
		]);
		const draft = { ...DRAFT, mcpEnabled: true, mcpServers: ['monday', 'notion'] };
		const tools = createAutomationEditorTools({
			draft,
			automation: null,
			canUseChatFeedback: true,
			userRole: 'admin',
		});

		const automation = await tools.get_automation.execute(
			{},
			{ experimental_context: { projectId: 'project-1', userId: 'user-1', mcpAccess: { mode: 'all' } } },
		);

		expect(mocks.getServersStatus).toHaveBeenCalledWith('project-1', 'user-1', { mode: 'all' });
		expect(automation.mcp).toEqual({
			enabled: true,
			selection: 'selected servers',
			servers: [
				{
					name: 'monday',
					status: 'ready',
					specFolder: '/agent/mcps/monday',
					tools: [{ name: 'create_item', description: 'Create an item on a board' }],
				},
				{ name: 'notion', status: 'not_available', specFolder: '', tools: [] },
			],
		});
	});

	it('only looks up past runs of a saved automation', async () => {
		expect(
			createAutomationEditorTools({
				draft: DRAFT,
				automation: null,
				canUseChatFeedback: true,
				userRole: 'admin',
			}),
		).not.toHaveProperty('get_automation_run_history');

		const tools = createAutomationEditorTools({
			draft: DRAFT,
			automation: EDITED_AUTOMATION,
			canUseChatFeedback: true,
			userRole: 'admin',
		});
		await runTool(tools, 'get_automation_run_history', { limit: 3 });
		expect(mocks.getAutomationRunHistory).toHaveBeenCalledWith('automation-1', { limit: 3 });
	});
});

describe('save_automation', () => {
	const CONTEXT = { experimental_context: { projectId: 'project-1', userId: 'user-1' } };

	beforeEach(() => {
		mocks.assertProjectCloudBillingAccess.mockReset().mockResolvedValue(undefined);
		mocks.getAutomation.mockReset().mockResolvedValue(SAVED_AUTOMATION);
		mocks.getUserRoleInProject.mockReset().mockResolvedValue('user');
		mocks.updateAutomation.mockReset().mockResolvedValue({ id: 'automation-1' });
		mocks.getAutomationById.mockReset().mockResolvedValue({ ...SAVED_AUTOMATION, webhookEnabled: true });
	});

	function createTools(draft: AutomationDraft, automation: EditedAutomation | null = EDITED_AUTOMATION) {
		return createAutomationEditorTools({ draft, automation, canUseChatFeedback: false, userRole: 'user' });
	}

	it('is only offered once the automation is saved', () => {
		expect(createTools(DRAFT, null)).not.toHaveProperty('save_automation');
		expect(createTools(DRAFT)).toHaveProperty('save_automation');
	});

	it('saves the draft with the changes made in the chat, leaving the automation paused', async () => {
		const tools = createTools(DRAFT);
		await tools.update_automation.execute({ webhook_enabled: true }, CONTEXT);

		const result = await tools.save_automation.execute({}, CONTEXT);

		expect(mocks.updateAutomation).toHaveBeenCalledWith(
			'project-1',
			'automation-1',
			expect.objectContaining({
				title: 'Weekly revenue',
				prompt: DRAFT.prompt,
				webhookEnabled: true,
				integrations: DRAFT.integrations,
				paused: true,
			}),
		);
		expect(result.automation.webhookEnabled).toBe(true);
	});

	it('keeps what was saved while the agent worked, unless the draft changed it too', async () => {
		mocks.getAutomation.mockResolvedValue({ ...SAVED_AUTOMATION, modelProvider: 'anthropic', modelId: 'claude' });
		const tools = createTools({ ...DRAFT, prompt: 'Summarize last week revenue by region.' });
		await tools.update_automation.execute({ webhook_enabled: true }, CONTEXT);

		await tools.save_automation.execute({}, CONTEXT);

		expect(mocks.updateAutomation).toHaveBeenCalledWith(
			'project-1',
			'automation-1',
			expect.objectContaining({
				prompt: 'Summarize last week revenue by region.',
				webhookEnabled: true,
				modelProvider: 'anthropic',
				modelId: 'claude',
			}),
		);
	});

	it('saves a field changed back after an earlier save of the run', async () => {
		const tools = createTools({ ...DRAFT, webhookEnabled: true });
		await tools.update_automation.execute({ title: 'Daily revenue' }, CONTEXT);
		await tools.save_automation.execute({}, CONTEXT);
		mocks.getAutomation.mockResolvedValue({
			...SAVED_AUTOMATION,
			title: 'Daily revenue',
			webhookEnabled: true,
			modelProvider: 'anthropic',
			modelId: 'claude',
		});

		await tools.update_automation.execute({ title: 'Weekly revenue' }, CONTEXT);
		await tools.save_automation.execute({}, CONTEXT);

		expect(mocks.updateAutomation).toHaveBeenLastCalledWith(
			'project-1',
			'automation-1',
			expect.objectContaining({ title: 'Weekly revenue', modelProvider: 'anthropic', modelId: 'claude' }),
		);
	});

	it.each([
		{ draft: DRAFT, error: 'Add a trigger' },
		{
			draft: { ...DRAFT, webhookEnabled: true, integrations: { email: { enabled: true, recipients: ['nope'] } } },
			error: 'Invalid email recipients: nope.',
		},
		{
			draft: {
				...DRAFT,
				webhookEnabled: true,
				integrations: { slack: { enabled: true, channelId: 'sales team' } },
			},
			error: 'malformed Slack channel',
		},
	])('refuses to save a draft the editor could not save: $error', async ({ draft, error }) => {
		await expect(createTools(draft).save_automation.execute({}, CONTEXT)).rejects.toThrow(error);
		expect(mocks.updateAutomation).not.toHaveBeenCalled();
	});
});

describe('automation editor runs', () => {
	const requestWithDraft = {
		message: { text: 'Run it daily' },
		mode: 'default',
		chatId: 'chat-1',
		automationDraft: DRAFT,
	};

	beforeEach(() => {
		mocks.assertProjectCloudBillingAccess.mockReset().mockResolvedValue(undefined);
		mocks.assertUserGroupFeature.mockReset().mockResolvedValue(undefined);
		mocks.getAutomation.mockReset().mockResolvedValue({ id: 'automation-1', title: 'Weekly revenue' });
		mocks.getAutomationRunAdminModeByChatId.mockReset().mockResolvedValue(null);
		mocks.getChatProjectId.mockReset().mockResolvedValue('project-1');
		mocks.getForkMetadata.mockReset();
		mocks.getUserRoleInProject.mockReset().mockResolvedValue('user');
		mocks.isOnboardingChat.mockReset().mockResolvedValue(false);
	});

	async function authorize(body: Record<string, unknown>) {
		return authorizeAgentRun({
			userId: 'user-1',
			currentProject: { id: 'project-1' } as never,
			body: body as AgentRequest,
		});
	}

	it('gives a message sent with the automation form the automation editor', async () => {
		mocks.getForkMetadata.mockResolvedValue({
			type: 'automation_edit',
			id: 'automation-1',
			title: '',
			authorName: '',
		});

		const run = await authorize(requestWithDraft);

		expect(mocks.getAutomation).toHaveBeenCalledWith('project-1', 'user-1', 'automation-1', 'editor');
		expect(run.profile).not.toBe(analyticsAgent);
		expect(run.profile.promptAppendix).toContain('editing one of their automations');
	});

	it.each([
		{ chatAdminMode: false, draftAdminMode: true, queriesAppDatabase: undefined },
		{ chatAdminMode: true, draftAdminMode: false, queriesAppDatabase: true },
	])(
		'keeps the chat data source at $chatAdminMode when the draft data source is $draftAdminMode',
		async ({ chatAdminMode, draftAdminMode, queriesAppDatabase }) => {
			mocks.getForkMetadata.mockResolvedValue({
				type: 'automation_edit',
				id: 'automation-1',
				title: '',
				authorName: '',
			});
			mocks.getUserRoleInProject.mockResolvedValue('admin');

			const run = await authorize({
				...requestWithDraft,
				adminMode: chatAdminMode,
				automationDraft: { ...DRAFT, adminMode: draftAdminMode },
			});

			expect(run.profile.queriesAppDatabase).toBe(queriesAppDatabase);
		},
	);

	it('needs the automation creation feature to draft a new automation', async () => {
		mocks.getForkMetadata.mockResolvedValue({ type: 'automation_edit', id: '', title: '', authorName: '' });

		const run = await authorize(requestWithDraft);

		expect(mocks.assertUserGroupFeature).toHaveBeenCalledWith('project-1', 'user-1', 'automationCreation');
		expect(mocks.getAutomation).not.toHaveBeenCalled();
		expect(run.profile.promptAppendix).toContain('creating a new automation');
	});

	it('refuses an automation the user does not own', async () => {
		mocks.getForkMetadata.mockResolvedValue({
			type: 'automation_edit',
			id: 'automation-2',
			title: '',
			authorName: '',
		});
		mocks.getAutomation.mockResolvedValue(null);

		await expect(authorize(requestWithDraft)).rejects.toThrow('Automation not found: automation-2');
	});

	it('refuses an automation draft outside an automation editing chat', async () => {
		mocks.getForkMetadata.mockResolvedValue({ type: 'story_question', id: 'story-1', title: '', authorName: '' });

		await expect(authorize(requestWithDraft)).rejects.toThrow('editing chat');
	});

	it.each([
		{ chat: 'a new chat', chatId: undefined },
		{ chat: 'an existing chat', chatId: 'chat-1' },
	])('keeps the analytics agent in $chat without the automation form', async ({ chatId }) => {
		const run = await authorize({ message: { text: 'Hello' }, mode: 'default', chatId });

		expect(run.profile).toBe(analyticsAgent);
		expect(mocks.getForkMetadata).not.toHaveBeenCalled();
	});
});
