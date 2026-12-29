import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getAutomationById: vi.fn(),
	createAutomationRun: vi.fn(),
	attachRunChat: vi.fn(),
	failAutomationRun: vi.fn(),
	createChat: vi.fn(),
	getChat: vi.fn(),
	getUser: vi.fn(),
	getGithubToken: vi.fn(),
	getUserRoleInProject: vi.fn(),
	createAgent: vi.fn(),
	initializeSkills: vi.fn(),
}));

vi.mock('../../src/queries/automation.queries', () => ({
	getAutomationById: mocks.getAutomationById,
	createAutomationRun: mocks.createAutomationRun,
	attachRunChat: mocks.attachRunChat,
	failAutomationRun: mocks.failAutomationRun,
}));
vi.mock('../../src/queries/chat.queries', () => ({
	createChat: mocks.createChat,
	getChat: mocks.getChat,
}));
vi.mock('../../src/queries/user.queries', () => ({
	getUser: mocks.getUser,
	getGithubToken: mocks.getGithubToken,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/services/agent', () => ({
	agentService: { create: mocks.createAgent },
}));
vi.mock('../../src/services/mcp', () => ({
	mcpService: { initializeMcpState: vi.fn() },
}));
vi.mock('../../src/services/skill', () => ({
	skillService: { initializeSkills: mocks.initializeSkills },
}));
vi.mock('../../src/services/automation-tools', () => ({
	AUTOMATION_INTEGRATION_TOOL_NAMES: [],
	createAutomationTools: vi.fn(() => ({})),
	getAutomationIntegrationToolNames: vi.fn(() => []),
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

import { env } from '../../src/env';
import { automationHandler, runAutomation } from '../../src/handlers/automation.handler';

describe('automation owner project access', () => {
	const initialAdminMode = env.ADMIN_MODE_ENABLED;

	afterEach(() => {
		env.ADMIN_MODE_ENABLED = initialAdminMode;
	});

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getAutomationById.mockResolvedValue({
			id: 'automation-1',
			projectId: 'project-1',
			userId: 'removed-owner',
			title: 'Orders',
			prompt: 'Send orders',
			integrations: {},
			mcpEnabled: false,
			mcpServers: null,
			modelProvider: null,
			modelId: null,
			timezone: null,
			enabled: true,
			adminMode: false,
		});
		mocks.createAutomationRun.mockResolvedValue({
			id: 'run-1',
			automationId: 'automation-1',
			status: 'running',
		});
		mocks.getUser.mockResolvedValue({
			id: 'removed-owner',
			email: 'removed@example.com',
		});
		mocks.createChat.mockResolvedValue([{ id: 'chat-1' }]);
		mocks.getChat.mockResolvedValue([{ id: 'chat-1', messages: [] }]);
		mocks.getGithubToken.mockResolvedValue(null);
		mocks.initializeSkills.mockResolvedValue(undefined);
		mocks.createAgent.mockRejectedValue(new Error('You do not have access to this project.'));
	});

	it('fails the run instead of changing principals after owner access is revoked', async () => {
		await expect(runAutomation('automation-1', { trigger: 'manual' })).rejects.toThrow('access to this project');
		expect(mocks.createAutomationRun).toHaveBeenCalledWith(
			expect.objectContaining({ automationId: 'automation-1', adminMode: false }),
		);
		expect(mocks.createAgent).toHaveBeenCalledWith(
			expect.objectContaining({ userId: 'removed-owner', projectId: 'project-1' }),
			undefined,
			expect.objectContaining({ usageCategory: 'automation' }),
			expect.any(Object),
		);
		expect(mocks.failAutomationRun).toHaveBeenCalledWith('run-1', 'You do not have access to this project.');
	});

	it('passes the scheduler-verified project through the run', async () => {
		await expect(automationHandler({ automationId: 'automation-1' })).rejects.toThrow(
			'You do not have access to this project.',
		);

		expect(mocks.createAgent).toHaveBeenCalledWith(expect.any(Object), undefined, expect.any(Object), {
			billingAccessVerifiedProjectId: 'project-1',
		});
	});

	it.each([
		{ enabled: true, ownerRole: 'user', error: 'The automation owner can no longer use admin mode.' },
		{ enabled: false, ownerRole: 'admin', error: 'Admin mode is turned off on this server.' },
	])('fails an admin-mode run before starting an agent ($error)', async ({ enabled, ownerRole, error }) => {
		env.ADMIN_MODE_ENABLED = enabled;
		mocks.getAutomationById.mockResolvedValue({
			id: 'automation-1',
			projectId: 'project-1',
			userId: 'removed-owner',
			adminMode: true,
			enabled: true,
		});
		mocks.getUserRoleInProject.mockResolvedValue(ownerRole);

		await expect(runAutomation('automation-1', { trigger: 'schedule' })).rejects.toThrow(error);

		expect(mocks.createAutomationRun).toHaveBeenCalledWith(
			expect.objectContaining({ automationId: 'automation-1', adminMode: true }),
		);
		expect(mocks.failAutomationRun).toHaveBeenCalledWith('run-1', error);
		expect(mocks.createChat).not.toHaveBeenCalled();
		expect(mocks.createAgent).not.toHaveBeenCalled();
	});

	it('skips a paused automation without starting a run', async () => {
		mocks.getAutomationById.mockResolvedValue({
			id: 'automation-1',
			projectId: 'project-1',
			userId: 'removed-owner',
			enabled: false,
		});

		await expect(automationHandler({ automationId: 'automation-1' })).resolves.toBeUndefined();

		expect(mocks.createAutomationRun).not.toHaveBeenCalled();
	});
});
