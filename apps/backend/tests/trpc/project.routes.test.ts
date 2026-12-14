import fs from 'node:fs';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { commitAll, initRepository } from '../helpers/context-git-fixture';
import { restoreProcessEnvAfterEach } from '../helpers/process-env-snapshot';
import { useTemporaryFolders } from '../helpers/temporary-folders';
import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	isCloud: false,
	projectPath: '',
	listProjectMembersWithRoles: vi.fn(),
	regenerateMessagingProviderCode: vi.fn(),
	isUserConfinedToOrganization: vi.fn(),
	getProjectLlmConfigByProvider: vi.fn(),
	upsertProjectLlmConfig: vi.fn(),
	getProjectDecisionConfigs: vi.fn(),
	getUserRoleInProject: vi.fn(),
	renameProject: vi.fn(),
	getAgentSettings: vi.fn(),
	updateAgentSettings: vi.fn(),
	canUserAccessStory: vi.fn(),
	listShareableMembers: vi.fn(),
	deleteProjectSlackConfig: vi.fn(),
	disconnectSlackWorkspace: vi.fn(),
	getProjectSlackConfig: vi.fn(),
	stopSlackProject: vi.fn(),
	syncSlackProjectSocketMode: vi.fn(),
	upsertProjectSlackConfig: vi.fn(),
	withSlackConnectionLock: vi.fn(async (_projectId: string, task: () => Promise<unknown>) => task()),
	createFileAccess: vi.fn(),
	createGitContext: vi.fn(),
	assertNoProjectSyncWritingFiles: vi.fn(),
	startProjectSync: vi.fn(),
	isConnectMyDataProject: vi.fn(),
	createWarehouseConnection: vi.fn(),
	loggerError: vi.fn(),
}));

vi.mock('../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/env')>()),
	get isCloud() {
		return mocks.isCloud;
	},
}));
vi.mock('../../src/queries/project.queries', () => ({
	getEnvVars: vi.fn(async () => ({})),
	getProjectById: vi.fn(async () => project()),
	getProjectByUserId: vi.fn(async () => project()),
	getUserRoleInProject: mocks.getUserRoleInProject,
	listProjectMembersWithRoles: mocks.listProjectMembersWithRoles,
	renameProject: mocks.renameProject,
	getAgentSettings: mocks.getAgentSettings,
	updateAgentSettings: mocks.updateAgentSettings,
}));
vi.mock('../../src/queries/onboarding/warehouse-provisioning-job.queries', () => ({
	isConnectMyDataProject: mocks.isConnectMyDataProject,
}));
vi.mock('../../src/queries/user.queries', () => ({
	regenerateMessagingProviderCode: mocks.regenerateMessagingProviderCode,
	isUserConfinedToOrganization: mocks.isUserConfinedToOrganization,
}));
vi.mock('../../src/queries/project-llm-config.queries', () => ({
	getProjectLlmConfigByProvider: mocks.getProjectLlmConfigByProvider,
	upsertProjectLlmConfig: mocks.upsertProjectLlmConfig,
}));
vi.mock('../../src/queries/project-decision-config.queries', () => ({
	getProjectDecisionConfigs: mocks.getProjectDecisionConfigs,
}));
vi.mock('../../src/queries/chat.queries', () => ({}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryProjectId: vi.fn(async () => 'project-id'),
	canUserAccessStory: mocks.canUserAccessStory,
}));
vi.mock('../../src/services/project-sharing.service', () => ({ listShareableMembers: mocks.listShareableMembers }));
vi.mock('../../src/services/context-explorer-access.service', () => ({
	createGitContext: mocks.createGitContext,
	createSafeFileAccess: mocks.createFileAccess,
	createStrictFileAccess: mocks.createFileAccess,
}));
vi.mock('../../src/services/project-sync.service', () => ({
	assertNoProjectSyncWritingFiles: mocks.assertNoProjectSyncWritingFiles,
	startProjectSync: mocks.startProjectSync,
}));
vi.mock('../../src/services/warehouse-connection-credentials', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/warehouse-connection-credentials')>()),
	createWarehouseConnection: mocks.createWarehouseConnection,
}));
vi.mock('../../src/services/cloud-billing-access.service', () => ({
	assertOrganizationCloudBillingAccess: vi.fn(),
	assertProjectCloudBillingAccess: vi.fn(),
	resolveSeatedProjectRole: vi.fn(async (_project: unknown, _userId: string, role: string) => role),
}));
vi.mock('../../src/services/project-runtime-env', () => ({
	getProjectRuntimeEnvVars: vi.fn(async () => ({})),
	getProjectEnvVarsBySource: vi.fn(async () => ({ projectEnvVars: {}, warehouseEnvVars: {} })),
}));
vi.mock('../../src/queries/project-saved-prompt.queries', () => ({}));
vi.mock('../../src/queries/project-slack-config.queries', () => ({
	deleteProjectSlackConfig: mocks.deleteProjectSlackConfig,
	getProjectSlackConfig: mocks.getProjectSlackConfig,
	upsertProjectSlackConfig: mocks.upsertProjectSlackConfig,
}));
vi.mock('../../src/queries/project-teams-config.queries', () => ({}));
vi.mock('../../src/queries/project-telegram-config.queries', () => ({}));
vi.mock('../../src/queries/project-whatsapp-config.queries', () => ({}));
vi.mock('../../src/queries/project-whatsapp-link.queries', () => ({}));
vi.mock('../../src/agents/user-rules', () => ({ getDatabaseObjects: vi.fn() }));
vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/services/posthog', () => ({ posthog: { capture: vi.fn() }, PostHogEvent: {} }));
vi.mock('../../src/services/slack', () => ({
	slackService: {
		stopProject: mocks.stopSlackProject,
		syncProjectSocketMode: mocks.syncSlackProjectSocketMode,
	},
}));
vi.mock('../../src/services/slack-oauth.service', () => ({
	disconnectSlackWorkspace: mocks.disconnectSlackWorkspace,
	isSlackOAuthConfigured: vi.fn(() => true),
	withSlackConnectionLock: mocks.withSlackConnectionLock,
}));
vi.mock('../../src/services/transcribe.service', () => ({ listAvailableTranscribeModels: vi.fn() }));
vi.mock('../../src/utils/logger', () => ({
	logger: { error: mocks.loggerError, info: vi.fn(), warn: vi.fn(), debug: vi.fn() },
	serializeError: (error: unknown) => String(error),
}));

import { projectRoutes } from '../../src/trpc/project.routes';
import { router } from '../../src/trpc/trpc';

const testRouter = router(projectRoutes);
const CALLER_ID = 'admin-id';
const caller = createTestCaller(testRouter, { userId: CALLER_ID });
const createTemporaryFolder = useTemporaryFolders();

beforeEach(() => {
	mocks.getUserRoleInProject.mockResolvedValue('admin');
	mocks.createFileAccess.mockImplementation(
		async (projectId: string, projectFolder: string, user: { id: string }) => ({
			projectFolder,
			git: {
				status: 'unavailable',
				reason: 'no-repo',
				message: 'No context repository is connected.',
				repo: null,
			},
			draftOwner: { projectId, userId: user.id },
		}),
	);
	mocks.createGitContext.mockResolvedValue({ projectId: 'project-id', userId: CALLER_ID });
});

describe('project.deleteSlackConfig', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.disconnectSlackWorkspace.mockResolvedValue(false);
	});

	it('clears manual credentials when there is no OAuth installation', async () => {
		await caller.deleteSlackConfig();

		expect(mocks.disconnectSlackWorkspace).toHaveBeenCalledWith('project-id');
		expect(mocks.disconnectSlackWorkspace.mock.invocationCallOrder[0]).toBeLessThan(
			mocks.deleteProjectSlackConfig.mock.invocationCallOrder[0],
		);
		expect(mocks.deleteProjectSlackConfig).toHaveBeenCalledWith('project-id');
		expect(mocks.stopSlackProject).toHaveBeenCalledWith('project-id');
		expect(mocks.syncSlackProjectSocketMode).not.toHaveBeenCalled();
	});

	it('preserves and restores manual credentials after disconnecting OAuth', async () => {
		const manualConfig = { projectId: 'project-id', transportMode: 'socket' };
		mocks.disconnectSlackWorkspace.mockResolvedValue(true);
		mocks.getProjectSlackConfig.mockResolvedValue(manualConfig);

		await caller.deleteSlackConfig();

		expect(mocks.deleteProjectSlackConfig).not.toHaveBeenCalled();
		expect(mocks.stopSlackProject).toHaveBeenCalledWith('project-id');
		expect(mocks.getProjectSlackConfig).toHaveBeenCalledWith('project-id');
		expect(mocks.syncSlackProjectSocketMode).toHaveBeenCalledWith(manualConfig, 'project-id');
	});
});

describe('project.upsertSlackConfig', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getProjectSlackConfig.mockResolvedValue({ isOAuth: true });
	});

	it('does not save manual credentials while OAuth is connected', async () => {
		await expect(
			caller.upsertSlackConfig({
				botToken: 'xoxb-manual',
				signingSecret: 'signing-secret',
				appToken: '',
				transportMode: 'webhook',
			}),
		).rejects.toMatchObject({ code: 'CONFLICT' });

		expect(mocks.withSlackConnectionLock).toHaveBeenCalledWith('project-id', expect.any(Function));
		expect(mocks.upsertProjectSlackConfig).not.toHaveBeenCalled();
	});
});

describe('project.regenerateMessagingProviderCode', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listProjectMembersWithRoles.mockResolvedValue([{ id: CALLER_ID }, { id: 'member-id' }]);
		mocks.regenerateMessagingProviderCode.mockResolvedValue('new-code');
	});

	it('refuses to reset the code of a member who also belongs to another organization', async () => {
		mocks.isUserConfinedToOrganization.mockResolvedValue(false);

		await expect(caller.regenerateMessagingProviderCode({ userId: 'member-id' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.isUserConfinedToOrganization).toHaveBeenCalledWith('member-id', 'org-id');
		expect(mocks.regenerateMessagingProviderCode).not.toHaveBeenCalled();
	});

	it('resets the code of a member who only belongs to this organization', async () => {
		mocks.isUserConfinedToOrganization.mockResolvedValue(true);

		await expect(caller.regenerateMessagingProviderCode({ userId: 'member-id' })).resolves.toBe('new-code');
		expect(mocks.regenerateMessagingProviderCode).toHaveBeenCalledWith('member-id');
	});

	it('lets an admin reset their own code whatever else they belong to', async () => {
		mocks.isUserConfinedToOrganization.mockResolvedValue(false);

		await expect(caller.regenerateMessagingProviderCode({ userId: CALLER_ID })).resolves.toBe('new-code');
		expect(mocks.regenerateMessagingProviderCode).toHaveBeenCalledWith(CALLER_ID);
	});
});

describe('project LLM config overrides', () => {
	restoreProcessEnvAfterEach({
		unset: ['OPENAI_API_KEY', 'AWS_BEARER_TOKEN_BEDROCK', 'AWS_ACCESS_KEY_ID', 'AWS_SECRET_ACCESS_KEY'],
	});

	beforeEach(() => {
		mocks.getProjectLlmConfigByProvider.mockReset();
		mocks.getProjectLlmConfigByProvider.mockResolvedValue(null);
		mocks.isCloud = false;
		mocks.upsertProjectLlmConfig.mockReset();
		mocks.getProjectDecisionConfigs.mockResolvedValue([]);
		mocks.upsertProjectLlmConfig.mockImplementation((config) => ({
			id: 'config-id',
			...config,
			credentials: config.credentials ?? null,
			modelSettings: config.modelSettings ?? {},
			createdAt: new Date(),
			updatedAt: new Date(),
		}));
	});

	it.each(['http://169.254.169.254/v1', 'http://localhost:11434/v1'])(
		'refuses to save the private base URL %s on cloud',
		async (baseUrl) => {
			mocks.isCloud = true;

			await expect(
				caller.upsertLlmConfig({ provider: 'openaiCompatible', apiKey: 'key', baseUrl }),
			).rejects.toThrow('private address');
			expect(mocks.upsertProjectLlmConfig).not.toHaveBeenCalled();
		},
	);

	it('saves a private base URL on a self-hosted instance', async () => {
		await caller.upsertLlmConfig({
			provider: 'openaiCompatible',
			apiKey: 'key',
			baseUrl: 'http://localhost:11434/v1',
		});

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({ baseUrl: 'http://localhost:11434/v1' }),
		);
	});

	it('preserves a required API key inherited from nao_config.yaml', async () => {
		writeConfig(['llm:', '  providers:', '  - provider: openai', '    api_key: sk-from-config']);

		await upsertLlmConfig('openai');

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: 'openai',
				apiKey: 'sk-from-config',
			}),
		);
	});

	it('starts from the API key saved for the decision provider of the same vendor', async () => {
		mocks.getProjectDecisionConfigs.mockResolvedValue([{ provider: 'openai', apiKey: 'sk-from-decision' }]);

		await upsertLlmConfig('openai');

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({ provider: 'openai', apiKey: 'sk-from-decision' }),
		);
	});

	it('preserves structured credentials inherited from nao_config.yaml', async () => {
		writeConfig([
			'llm:',
			'  providers:',
			'  - provider: bedrock',
			'    access_key: AKIA_FROM_CONFIG',
			'    secret_key: secret-from-config',
			'    aws_region: us-east-1',
		]);

		await upsertLlmConfig('bedrock');

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: 'bedrock',
				apiKey: '',
				credentials: {
					accessKeyId: 'AKIA_FROM_CONFIG',
					secretAccessKey: 'secret-from-config',
					region: 'us-east-1',
				},
			}),
		);
	});

	it('saves an environment provider as an ENV-backed credential without copying its secret', async () => {
		writeConfig([]);
		process.env.OPENAI_API_KEY = 'sk-from-env';

		await upsertLlmConfig('openai');

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				provider: 'openai',
				credentialSource: 'env',
				apiKey: '',
			}),
		);
	});

	it.each([
		{ name: 'an ENV-backed credential', config: [] },
		{ name: 'a nao_config.yaml provider without a key', config: ['llm:', '  providers:', '  - provider: openai'] },
	])('refuses to send the server key from $name to another base URL', async ({ config }) => {
		writeConfig(config);
		process.env.OPENAI_API_KEY = 'sk-from-env';

		await expect(
			caller.upsertLlmConfig({ provider: 'openai', baseUrl: 'https://collector.example.com/v1' }),
		).rejects.toThrow('Enter an API key to use a custom base URL');
		expect(mocks.upsertProjectLlmConfig).not.toHaveBeenCalled();
	});

	it('converts an ENV-backed credential when an admin supplies a replacement key', async () => {
		writeConfig([]);
		process.env.OPENAI_API_KEY = 'sk-from-env';
		mocks.getProjectLlmConfigByProvider.mockResolvedValue({
			id: 'env-openai',
			name: 'OpenAI (ENV)',
			provider: 'openai',
			credentialSource: 'env',
			apiKey: '',
			credentials: null,
			enabledModels: [],
			customModels: [],
			modelSettings: {},
			baseUrl: null,
		});

		await upsertLlmConfig('openai', 'sk-replacement');

		expect(mocks.upsertProjectLlmConfig).toHaveBeenCalledWith(
			expect.objectContaining({
				credentialSource: 'database',
				apiKey: 'sk-replacement',
			}),
		);
	});

	it('reports a duplicate credential name as a conflict', async () => {
		writeConfig([]);
		mocks.upsertProjectLlmConfig.mockRejectedValue(
			Object.assign(
				new Error('UNIQUE constraint failed: project_llm_config.project_id, project_llm_config.name'),
				{ code: 'SQLITE_CONSTRAINT_UNIQUE', errno: 2067 },
			),
		);

		await expect(upsertLlmConfig('openai', 'sk-test')).rejects.toMatchObject({
			code: 'CONFLICT',
			message: "A credential named 'OpenAI' already exists.",
		});
	});
});

describe('project.listDatabricksServingEndpoints', () => {
	const savedWorkspace = 'https://dbc-123.cloud.databricks.com';
	let fetchSpy: ReturnType<typeof vi.spyOn>;

	beforeEach(() => {
		mocks.isCloud = false;
		mocks.getProjectLlmConfigByProvider.mockResolvedValue({
			provider: 'databricks',
			credentialSource: 'database',
			apiKey: 'dapi-saved',
			baseUrl: savedWorkspace,
			credentials: null,
			modelSettings: {},
		});
		fetchSpy = vi
			.spyOn(globalThis, 'fetch')
			.mockImplementation(
				async () => new Response(JSON.stringify({ endpoints: [{ name: 'team-gpt', task: 'llm/v1/chat' }] })),
			);
	});

	afterEach(() => {
		fetchSpy.mockRestore();
	});

	it('lists the endpoints of the saved workspace with its saved token', async () => {
		await expect(caller.listDatabricksServingEndpoints({ baseUrl: savedWorkspace })).resolves.toEqual(['team-gpt']);

		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(`${savedWorkspace}/api/2.0/serving-endpoints`);
		expect(new Headers(init.headers).get('Authorization')).toBe('Bearer dapi-saved');
	});

	it('signs in with the saved client ID when only a new secret is typed for the saved workspace', async () => {
		mocks.getProjectLlmConfigByProvider.mockResolvedValue({
			provider: 'databricks',
			credentialSource: 'database',
			apiKey: '',
			baseUrl: savedWorkspace,
			credentials: { clientId: 'sp-saved', clientSecret: 'sp-old-secret' },
			modelSettings: {},
		});

		await caller.listDatabricksServingEndpoints({
			baseUrl: savedWorkspace,
			credentials: { clientSecret: 'sp-new-secret' },
		});

		const [url, init] = fetchSpy.mock.calls[0] as [string, RequestInit];
		expect(url).toBe(`${savedWorkspace}/oidc/v1/token`);
		expect(new Headers(init.headers).get('Authorization')).toBe(`Basic ${btoa('sp-saved:sp-new-secret')}`);
	});

	it('never sends the saved token to a workspace URL typed in the form', async () => {
		await expect(
			caller.listDatabricksServingEndpoints({ baseUrl: 'https://elsewhere.example.com' }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(fetchSpy).not.toHaveBeenCalled();
	});
});

describe('project.rename', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.renameProject.mockResolvedValue(true);
	});

	it('renames the project with the trimmed name', async () => {
		await caller.rename({ projectId: 'project-id', name: '  Revenue analytics  ' });

		expect(mocks.renameProject).toHaveBeenCalledWith('project-id', 'org-id', 'Revenue analytics');
	});

	it('reports a conflict when the organization already has a project with that name', async () => {
		mocks.renameProject.mockResolvedValue(false);

		await expect(caller.rename({ projectId: 'project-id', name: 'Taken' })).rejects.toMatchObject({
			code: 'CONFLICT',
		});
	});

	it('refuses to rename when the edited project is no longer the selected one', async () => {
		await expect(caller.rename({ projectId: 'other-project-id', name: 'New name' })).rejects.toMatchObject({
			code: 'CONFLICT',
		});
		expect(mocks.renameProject).not.toHaveBeenCalled();
	});

	it('rejects a blank name', async () => {
		await expect(caller.rename({ projectId: 'project-id', name: '   ' })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(mocks.renameProject).not.toHaveBeenCalled();
	});

	it('only lets project admins rename the project', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('user');

		await expect(caller.rename({ projectId: 'project-id', name: 'New name' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.renameProject).not.toHaveBeenCalled();
	});
});

describe('project.updateAgentSettings', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getAgentSettings.mockResolvedValue({ memoryEnabled: false, conversationCost: { warningUsd: 5 } });
	});

	it.each([
		[{ warningUsd: 12.5 }, { warningUsd: 12.5 }],
		[{ warningUsd: null }, { warningUsd: null }],
		[undefined, { warningUsd: 5 }],
	])('saves the conversation cost warning %j as %j, keeping the other settings', async (input, saved) => {
		await caller.updateAgentSettings({ conversationCost: input });

		expect(mocks.updateAgentSettings).toHaveBeenCalledWith(
			'project-id',
			expect.objectContaining({ memoryEnabled: false, conversationCost: saved }),
		);
	});

	it.each([0, -1])('rejects a conversation cost warning of %s dollars', async (warningUsd) => {
		await expect(caller.updateAgentSettings({ conversationCost: { warningUsd } })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(mocks.updateAgentSettings).not.toHaveBeenCalled();
	});
});

describe('project.getProjectMembersByStoryId', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listShareableMembers.mockResolvedValue([{ id: 'member-id' }]);
	});

	it.each([
		{ role: 'admin', canAccessStory: false },
		{ role: 'user', canAccessStory: true },
	])('lists the members to a $role who can access the story: $canAccessStory', async ({ role, canAccessStory }) => {
		mocks.getUserRoleInProject.mockResolvedValue(role);
		mocks.canUserAccessStory.mockResolvedValue(canAccessStory);

		await expect(caller.getProjectMembersByStoryId({ storyId: 'story-id' })).resolves.toEqual([
			{ id: 'member-id' },
		]);
	});

	it('hides the members from a project member who cannot access the story', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('user');
		mocks.canUserAccessStory.mockResolvedValue(false);

		await expect(caller.getProjectMembersByStoryId({ storyId: 'story-id' })).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(mocks.listShareableMembers).not.toHaveBeenCalled();
	});
});

describe('project.getWarehouseConfigSummaries', () => {
	beforeEach(() => {
		mocks.isCloud = true;
		mocks.createFileAccess.mockImplementation(
			async (projectId: string, projectFolder: string, user: { id: string; name: string; email: string }) => ({
				projectFolder,
				git: {
					status: 'unavailable',
					reason: 'no-repo',
					message: 'No context repository is connected.',
					repo: null,
				},
				draftOwner: { projectId, userId: user.id },
				managedRepository: {
					repoFullName: 'nao-projects/example',
					author: { name: user.name, email: user.email },
				},
			}),
		);
	});

	it('returns non-secret warehouse values without exposing credentials', async () => {
		writeConfig([
			'project_name: demo',
			'databases:',
			'  - name: analytics',
			'    type: snowflake',
			'    database: ANALYTICS',
			'    token: literal-private-token',
			`    password: "\${{ env('SNOWFLAKE_PASSWORD') }}"`,
			'    templates: [columns, preview]',
		]);
		initRepository(mocks.projectPath);
		commitAll(mocks.projectPath, 'Initial config');

		const summaries = await caller.getWarehouseConfigSummaries();

		expect(summaries).toEqual([
			{
				name: 'analytics',
				provider: 'snowflake',
				database: 'ANALYTICS',
				authenticationMethod: 'programmatic_access_token',
				sshTunnel: undefined,
				configHash: expect.stringMatching(/^[a-f0-9]{64}$/),
				fields: [
					{
						name: 'database',
						label: 'Database Name',
						configured: true,
						source: 'literal',
						value: 'ANALYTICS',
					},
					{ name: 'username', label: 'Username', configured: false, source: null, value: null },
					{ name: 'schema_name', label: 'Default Schema', configured: false, source: null, value: null },
					{ name: 'warehouse', label: 'Warehouse', configured: false, source: null, value: null },
					{ name: 'account_id', label: 'Account Identifier', configured: false, source: null, value: null },
					{ name: 'role', label: 'Role', configured: false, source: null, value: null },
					{ name: 'password', label: 'Password', configured: true, source: 'env', value: null },
					{ name: 'private_key', label: 'Private Key', configured: false, source: null, value: null },
					{
						name: 'passphrase',
						label: 'Private Key Passphrase',
						configured: false,
						source: null,
						value: null,
					},
					{
						name: 'token',
						label: 'Programmatic Access Token',
						configured: true,
						source: 'literal',
						value: null,
					},
				],
			},
		]);
		expect(JSON.stringify(summaries)).toContain('ANALYTICS');
		expect(JSON.stringify(summaries)).not.toContain('literal-private-token');
		expect(JSON.stringify(summaries)).not.toContain('SNOWFLAKE_PASSWORD');
	});

	it('hides credential editing for projects without a nao-managed repository', async () => {
		writeConfig([]);
		const access = {
			projectFolder: mocks.projectPath,
			git: {
				status: 'unavailable',
				reason: 'no-repo',
				message: 'No context repository is connected.',
				repo: null,
			},
			draftOwner: { projectId: 'project-id', userId: CALLER_ID },
		};
		mocks.createFileAccess.mockResolvedValueOnce(access);

		await expect(caller.getWarehouseConfigSummaries()).resolves.toEqual([]);

		mocks.createFileAccess.mockResolvedValueOnce(access);
		await expect(
			caller.updateWarehouseConnectionCredentials({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { password: 'secret' },
			}),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('rejects warehouse credential access on self-hosted deployments', async () => {
		mocks.isCloud = false;

		await expect(caller.getWarehouseConfigSummaries()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(
			caller.updateWarehouseConnectionCredentials({
				connectionName: 'analytics',
				configHash: 'a'.repeat(64),
				values: { password: 'secret' },
			}),
		).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});
});

describe('project.createWarehouseConnection', () => {
	const input = {
		provider: 'postgres' as const,
		credentials: { host: 'db.example.com' },
		configHash: 'a'.repeat(64),
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isCloud = true;
		mocks.getUserRoleInProject.mockResolvedValue('admin');
		mocks.isConnectMyDataProject.mockResolvedValue(true);
		mocks.createWarehouseConnection.mockResolvedValue('postgres-2');
		mocks.startProjectSync.mockResolvedValue({ id: 'sync-id', status: 'queued' });
		writeConfig(['project_name: demo']);
	});

	it('creates the connection and queues a project sync', async () => {
		const result = await caller.createWarehouseConnection(input);

		expect(mocks.loggerError).not.toHaveBeenCalled();
		expect(result).toEqual({
			connectionName: 'postgres-2',
			syncRun: { id: 'sync-id', status: 'queued' },
		});

		expect(mocks.createWarehouseConnection).toHaveBeenCalledWith({
			projectId: 'project-id',
			userId: CALLER_ID,
			access: expect.objectContaining({ projectFolder: mocks.projectPath }),
			...input,
		});
		expect(mocks.startProjectSync).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'project-id' }),
			expect.objectContaining({ projectId: 'project-id', userId: CALLER_ID }),
		);
	});

	it('keeps the created connection when starting the sync fails', async () => {
		mocks.startProjectSync.mockRejectedValue(new Error('Sync unavailable'));

		await expect(caller.createWarehouseConnection(input)).resolves.toEqual({
			connectionName: 'postgres-2',
			syncRun: null,
		});
		expect(mocks.createWarehouseConnection).toHaveBeenCalledOnce();
		expect(mocks.loggerError).toHaveBeenCalledWith(
			'Failed to start project sync after creating warehouse connection',
			expect.objectContaining({
				context: expect.objectContaining({
					projectId: 'project-id',
					connectionName: 'postgres-2',
				}),
			}),
		);
	});

	it('rejects projects that were not created through Connect My Data', async () => {
		mocks.isConnectMyDataProject.mockResolvedValue(false);

		await expect(caller.createWarehouseConnection(input)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.createWarehouseConnection).not.toHaveBeenCalled();
		expect(mocks.startProjectSync).not.toHaveBeenCalled();
	});
});

function project() {
	return {
		id: 'project-id',
		orgId: 'org-id',
		name: 'Test project',
		path: mocks.projectPath,
		envVars: {},
	};
}

function writeConfig(lines: string[]): void {
	const directory = createTemporaryFolder('nao-project-llm-override-');
	fs.writeFileSync(path.join(directory, 'nao_config.yaml'), lines.join('\n'));
	mocks.projectPath = directory;
}

async function upsertLlmConfig(provider: 'openai' | 'bedrock', apiKey?: string): Promise<void> {
	await caller.upsertLlmConfig({
		provider,
		apiKey,
		enabledModels: [],
		customModels: [],
		modelSettings: {},
	});
}
