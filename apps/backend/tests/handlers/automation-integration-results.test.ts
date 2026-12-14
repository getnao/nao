import { DrizzleQueryError } from 'drizzle-orm';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getAutomationById: vi.fn(),
	createAutomationRun: vi.fn(),
	attachRunChat: vi.fn(),
	completeAutomationRun: vi.fn(),
	failAutomationRun: vi.fn(),
	createChat: vi.fn(),
	getChat: vi.fn(),
	getChatMessages: vi.fn(),
	getUser: vi.fn(),
	getGithubToken: vi.fn(),
	createAgent: vi.fn(),
}));

vi.mock('../../src/queries/automation.queries', () => ({
	getAutomationById: mocks.getAutomationById,
	createAutomationRun: mocks.createAutomationRun,
	attachRunChat: mocks.attachRunChat,
	completeAutomationRun: mocks.completeAutomationRun,
	failAutomationRun: mocks.failAutomationRun,
	setRunLlmConfig: vi.fn(),
}));
vi.mock('../../src/queries/chat.queries', () => ({
	createChat: mocks.createChat,
	getChat: mocks.getChat,
	getChatMessages: mocks.getChatMessages,
	upsertMessage: vi.fn(),
}));
vi.mock('../../src/queries/user.queries', () => ({
	getUser: mocks.getUser,
	getGithubToken: mocks.getGithubToken,
}));
vi.mock('../../src/services/agent', () => ({
	agentService: { create: mocks.createAgent },
}));
vi.mock('../../src/services/mcp', () => ({
	mcpService: { initializeMcpState: vi.fn() },
}));
vi.mock('../../src/services/skill', () => ({
	skillService: { initializeSkills: vi.fn() },
}));
vi.mock('../../src/services/automation-tools', () => ({
	AUTOMATION_INTEGRATION_TOOL_NAMES: ['send_automation_email', 'send_automation_slack_message'],
	createAutomationTools: vi.fn(() => ({})),
	getAutomationIntegrationToolNames: vi.fn(() => ['send_automation_slack_message']),
	isGithubAutomationTool: vi.fn(() => false),
}));
vi.mock('../../src/agents/tools', () => ({
	getTools: vi.fn(() => ({})),
}));
vi.mock('../../src/components/ai/automation-run-prompt', () => ({
	renderAutomationRunPrompt: vi.fn(() => 'run automation'),
}));
vi.mock('../../src/utils/logger', () => ({
	logger: { info: vi.fn(), error: vi.fn() },
}));

import { interruptRunningAutomations, runAutomation } from '../../src/handlers/automation.handler';

describe('automation run integration results', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getAutomationById.mockResolvedValue({
			id: 'automation-1',
			projectId: 'project-1',
			userId: 'user-1',
			title: 'Orders',
			prompt: 'Send orders',
			integrations: { slack: { enabled: true, channelId: 'C0123456789, #sales, sales team' } },
			mcpEnabled: false,
			modelProvider: null,
			modelId: null,
			timezone: null,
			enabled: true,
		});
		mocks.createAutomationRun.mockResolvedValue({ id: 'run-1', automationId: 'automation-1', status: 'running' });
		mocks.getUser.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
		mocks.createChat.mockResolvedValue([{ id: 'chat-1' }]);
		mocks.getChat.mockResolvedValue([{ id: 'chat-1', messages: [] }]);
		mocks.getGithubToken.mockResolvedValue(null);
		mocks.createAgent.mockResolvedValue({
			stream: createEmptyStream,
			getModelSelection: () => ({ provider: 'openai', modelId: 'gpt-5-mini', llmConfigId: 'config-1' }),
		});
	});

	it('records one Slack result per channel', async () => {
		mocks.getChatMessages.mockResolvedValue([
			{
				id: 'message-1',
				role: 'assistant',
				parts: [
					slackToolPart('call-1', {
						ok: true,
						threadId: 'slack:C0123456789:111.222',
						attachments: [],
						deliveries: [
							{ channel: 'C0123456789', ok: true, threadId: 'slack:C0123456789:111.222' },
							{ channel: '#sales', ok: false, error: 'not_in_channel' },
							{ channel: 'sales team', ok: false, error: 'Channel names cannot contain spaces.' },
						],
					}),
				],
			},
		]);

		await runAutomation('automation-1', { trigger: 'manual' });

		expect(mocks.completeAutomationRun).toHaveBeenCalledWith('run-1', [
			{
				type: 'slack',
				label: 'send_automation_slack_message',
				ok: true,
				message: undefined,
				destination: 'C0123456789',
			},
			{
				type: 'slack',
				label: 'send_automation_slack_message',
				ok: false,
				message: 'not_in_channel',
				destination: '#sales',
			},
			{
				type: 'slack',
				label: 'send_automation_slack_message',
				ok: false,
				message: 'Channel names cannot contain spaces.',
				destination: 'sales team',
			},
		]);
	});

	it.each([
		['a plain error', 'Your credit balance is too low.'],
		['a JSON error', JSON.stringify({ error: { message: 'Your credit balance is too low.' } })],
	])('fails the run with the model error when the model streams %s', async (_label, errorText) => {
		const providerError = new Error('Your credit balance is too low.');
		mocks.createAgent.mockResolvedValue({
			stream: () => createErrorStream(errorText),
			streamError: providerError,
			getModelSelection: () => ({ provider: 'anthropic', modelId: 'claude-opus-4-8' }),
		});
		mocks.getChatMessages.mockResolvedValue([]);

		await expect(runAutomation('automation-1', { trigger: 'schedule' })).rejects.toMatchObject({
			cause: providerError,
		});

		expect(mocks.failAutomationRun).toHaveBeenCalledWith('run-1', 'Model error: Your credit balance is too low.');
	});

	it('fails the run with the database reason instead of the failed query', async () => {
		const driverError = new Error('invalid byte sequence for encoding "UTF8": 0x00');
		mocks.getChatMessages.mockRejectedValue(
			new DrizzleQueryError(
				'insert into "message_part" ("id", "text") values ($1, $2)',
				['part-1', 'secret'],
				driverError,
			),
		);

		await expect(runAutomation('automation-1', { trigger: 'schedule' })).rejects.toThrow();

		expect(mocks.failAutomationRun).toHaveBeenCalledWith(
			'run-1',
			'Database error: invalid byte sequence for encoding "UTF8": 0x00',
		);
	});
});

describe('interrupting automation runs on shutdown', () => {
	const interruptedMessage = 'The automation run was interrupted because the server running it stopped.';

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getAutomationById.mockResolvedValue({ id: 'automation-1', projectId: 'project-1', userId: 'user-1' });
		mocks.createAutomationRun.mockResolvedValue({ id: 'run-1', automationId: 'automation-1', status: 'running' });
		mocks.getUser.mockResolvedValue({ id: 'user-1', email: 'user@example.com' });
		mocks.createChat.mockResolvedValue([{ id: 'chat-1' }]);
		mocks.getChat.mockResolvedValue([{ id: 'chat-1', messages: [] }]);
		mocks.getChatMessages.mockResolvedValue([]);
	});

	it('fails the running run before stopping its agent', async () => {
		const agent = createStoppableAgent();
		mocks.createAgent.mockResolvedValue(agent);

		const run = runAutomation('automation-1', { trigger: 'manual' }).catch((error: Error) => error);
		await vi.waitFor(() => expect(agent.stream).toHaveBeenCalled());
		await interruptRunningAutomations();

		expect(mocks.failAutomationRun).toHaveBeenNthCalledWith(1, 'run-1', interruptedMessage);
		expect(agent.isStopped).toBe(true);
		expect(await run).toBeInstanceOf(Error);
	});

	it('never starts the agent of a run interrupted during its setup', async () => {
		const agent = createStoppableAgent();
		let finishSetup = () => {};
		mocks.createAgent.mockReturnValue(
			new Promise((resolve) => {
				finishSetup = () => resolve(agent);
			}),
		);

		const run = runAutomation('automation-1', { trigger: 'manual' }).catch((error: Error) => error);
		await vi.waitFor(() => expect(mocks.createAgent).toHaveBeenCalled());
		await interruptRunningAutomations();
		finishSetup();

		expect(await run).toBeInstanceOf(Error);
		expect(agent.stream).not.toHaveBeenCalled();
		expect(mocks.failAutomationRun).toHaveBeenNthCalledWith(1, 'run-1', interruptedMessage);
	});
});

function createStoppableAgent() {
	let closeStream = () => {};
	const agent = {
		isStopped: false,
		stream: vi.fn(
			() =>
				new ReadableStream({
					start(controller) {
						closeStream = () => controller.close();
					},
				}),
		),
		stop: () => {
			agent.isStopped = true;
			closeStream();
		},
		waitUntilFinished: () => Promise.resolve(),
		getModelSelection: () => ({ provider: 'openai', modelId: 'gpt-5-mini' }),
	};
	return agent;
}

function createEmptyStream() {
	return new ReadableStream({
		start(controller) {
			controller.close();
		},
	});
}

function createErrorStream(errorText: string) {
	return new ReadableStream({
		start(controller) {
			controller.enqueue({ type: 'start', messageId: 'message-1' });
			controller.enqueue({ type: 'error', errorText });
			controller.close();
		},
	});
}

function slackToolPart(toolCallId: string, output: unknown) {
	return {
		type: 'tool-send_automation_slack_message',
		toolCallId,
		state: 'output-available',
		input: { text: 'Weekly report' },
		output,
	};
}
