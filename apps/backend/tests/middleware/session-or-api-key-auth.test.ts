import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getSession: vi.fn(),
	getMcpAppSession: vi.fn(),
	getProjectById: vi.fn(),
	getProjectByOrgAndName: vi.fn(),
	getProjectByUserId: vi.fn(),
	validateApiKey: vi.fn(),
	isSelfHostedMultiProjectEnabled: vi.fn(),
	isCloud: false,
}));

vi.mock('../../src/env', () => ({
	get isCloud() {
		return mocks.isCloud;
	},
}));

vi.mock('../../src/auth', () => ({
	getSession: mocks.getSession,
	getMcpAppSession: mocks.getMcpAppSession,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectById: mocks.getProjectById,
	getProjectByOrgAndName: mocks.getProjectByOrgAndName,
	getProjectByUserId: mocks.getProjectByUserId,
}));
vi.mock('../../src/services/api-key.service', () => ({
	isApiKey: (token: string) => token.startsWith('nao_'),
	validateApiKey: mocks.validateApiKey,
}));
vi.mock('../../src/services/multi-project.service', () => ({
	isSelfHostedMultiProjectEnabled: mocks.isSelfHostedMultiProjectEnabled,
}));

import { sessionOrApiKeyAuthMiddleware, sessionOrMcpAppAuthMiddleware } from '../../src/middleware/auth';

const KEY_CREATOR = { id: 'creator-id', deactivatedAt: null };
const ORG_PROJECT = { id: 'org-project-id', orgId: 'org-id' };

describe('sessionOrApiKeyAuthMiddleware', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.validateApiKey.mockResolvedValue({
			createdBy: KEY_CREATOR.id,
			creator: KEY_CREATOR,
			organization: { id: 'org-id' },
		});
		mocks.getProjectByOrgAndName.mockResolvedValue(ORG_PROJECT);
		mocks.getProjectByUserId.mockResolvedValue(null);
		mocks.isSelfHostedMultiProjectEnabled.mockResolvedValue(false);
		mocks.isCloud = false;
	});

	it('authenticates as the key creator on the named project of the key organization', async () => {
		const { request, reply } = await authenticate({
			authorization: 'Bearer nao_valid',
			'x-nao-project-name': 'shop',
		});

		expect(mocks.validateApiKey).toHaveBeenCalledWith('nao_valid');
		expect(mocks.getProjectByOrgAndName).toHaveBeenCalledWith('org-id', 'shop');
		expect(mocks.getSession).not.toHaveBeenCalled();
		expect(request.user).toBe(KEY_CREATOR);
		expect(request.actorUserId).toBe(KEY_CREATOR.id);
		expect(request.project).toBe(ORG_PROJECT);
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('rejects an unknown API key without falling back to session auth', async () => {
		mocks.validateApiKey.mockResolvedValue(null);

		const { request, reply } = await authenticate({ authorization: 'Bearer nao_revoked' });

		expect(reply.status).toHaveBeenCalledWith(401);
		expect(reply.send).toHaveBeenCalledWith({ error: 'Invalid API key' });
		expect(mocks.getSession).not.toHaveBeenCalled();
		expect(request.user).toBeUndefined();
	});

	it.each([
		{ instance: 'nao Cloud', isCloud: true, isMultiProject: false },
		{ instance: 'a self-hosted instance serving several projects', isCloud: false, isMultiProject: true },
	])('refuses a project name the organization does not have on $instance', async ({ isCloud, isMultiProject }) => {
		mocks.isCloud = isCloud;
		mocks.isSelfHostedMultiProjectEnabled.mockResolvedValue(isMultiProject);
		mocks.getProjectByOrgAndName.mockResolvedValue(null);
		mocks.getProjectByUserId.mockResolvedValue(ORG_PROJECT);

		const { request, reply } = await authenticate({
			authorization: 'Bearer nao_valid',
			'x-nao-project-name': 'never-deployed',
		});

		expect(reply.status).toHaveBeenCalledWith(400);
		expect(reply.send).toHaveBeenCalledWith({ error: expect.stringContaining('"never-deployed" does not exist') });
		expect(request.project).toBeUndefined();
	});

	it('falls back to the default project when it belongs to the key organization', async () => {
		mocks.getProjectByOrgAndName.mockResolvedValue(null);
		mocks.getProjectByUserId.mockResolvedValue(ORG_PROJECT);

		const { request } = await authenticate({
			authorization: 'Bearer nao_valid',
			'x-nao-project-name': 'local-folder-name-differs',
		});

		expect(mocks.getProjectByUserId).toHaveBeenCalledWith(KEY_CREATOR.id, null);
		expect(request.project).toBe(ORG_PROJECT);
	});

	it('does not select a default project outside the key organization', async () => {
		mocks.getProjectByOrgAndName.mockResolvedValue(null);
		mocks.getProjectByUserId.mockResolvedValue({ id: 'other-project-id', orgId: 'other-org-id' });

		const { request, reply } = await authenticate({
			authorization: 'Bearer nao_valid',
			'x-nao-project-name': 'shop',
			'x-nao-project-id': 'other-project-id',
		});

		expect(mocks.getProjectByUserId).toHaveBeenCalledWith(KEY_CREATOR.id, 'other-project-id');
		expect(request.project).toBeNull();
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('uses session auth for bearer tokens that are not API keys', async () => {
		const sessionUser = { id: 'session-user-id' };
		mocks.getSession.mockResolvedValue({ user: sessionUser, session: { id: 'session-id' } });
		mocks.getProjectByUserId.mockResolvedValue(ORG_PROJECT);

		const { request, reply } = await authenticate({
			authorization: 'Bearer cli-session-token',
			'x-nao-project-id': 'org-project-id',
		});

		expect(mocks.validateApiKey).not.toHaveBeenCalled();
		expect(mocks.getProjectByUserId).toHaveBeenCalledWith('session-user-id', 'org-project-id');
		expect(request.user).toBe(sessionUser);
		expect(request.project).toBe(ORG_PROJECT);
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('rejects a session whose user must set up two-factor authentication first', async () => {
		mocks.getSession.mockResolvedValue({ user: { id: 'session-user-id' }, twoFactorSetupRequired: true });

		const { request, reply } = await authenticate({});

		expect(reply.status).toHaveBeenCalledWith(403);
		expect(request.user).toBeUndefined();
	});

	it('rejects requests with neither an API key nor a session', async () => {
		mocks.getSession.mockResolvedValue(null);

		const { reply } = await authenticate({});

		expect(reply.status).toHaveBeenCalledWith(401);
		expect(reply.send).toHaveBeenCalledWith({ error: 'Unauthorized' });
	});
});

describe('sessionOrMcpAppAuthMiddleware', () => {
	const APP_USER = { id: 'app-user-id' };
	const APP_PROJECT = { id: 'app-project-id', orgId: 'org-id' };

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getSession.mockResolvedValue(null);
		mocks.getMcpAppSession.mockResolvedValue({
			user: APP_USER,
			projectId: APP_PROJECT.id,
			twoFactorSetupRequired: false,
		});
		mocks.getProjectById.mockResolvedValue(APP_PROJECT);
	});

	it('signs the app session in on the only project it was opened for', async () => {
		const { request, reply } = await authenticate(
			{ authorization: 'Bearer naoapp_valid', 'x-nao-project-id': 'other-project-id' },
			sessionOrMcpAppAuthMiddleware,
		);

		expect(request.user).toBe(APP_USER);
		expect(request.mcpAppProjectId).toBe(APP_PROJECT.id);
		expect(request.project).toBe(APP_PROJECT);
		expect(mocks.getProjectByUserId).not.toHaveBeenCalled();
		expect(reply.status).not.toHaveBeenCalled();
	});

	it('keeps the nao sign-in when the request carries one too', async () => {
		const sessionUser = { id: 'session-user-id' };
		mocks.getSession.mockResolvedValue({ user: sessionUser, session: { id: 'session-id' } });

		const { request } = await authenticate({ authorization: 'Bearer naoapp_valid' }, sessionOrMcpAppAuthMiddleware);

		expect(request.user).toBe(sessionUser);
		expect(request.mcpAppProjectId).toBeUndefined();
	});

	it('refuses a request with neither a nao sign-in nor a live app session', async () => {
		mocks.getMcpAppSession.mockResolvedValue(null);

		const { request, reply } = await authenticate(
			{ authorization: 'Bearer naoapp_expired' },
			sessionOrMcpAppAuthMiddleware,
		);

		expect(reply.status).toHaveBeenCalledWith(401);
		expect(request.user).toBeUndefined();
	});
});

async function authenticate(headers: Record<string, string>, middleware = sessionOrApiKeyAuthMiddleware) {
	const request: Record<string, unknown> = { headers };
	const reply = createReply();
	await middleware(request as never, reply as never);
	return { request, reply };
}

function createReply() {
	const reply = {
		status: vi.fn(),
		send: vi.fn((body) => body),
	};
	reply.status.mockReturnValue(reply);
	return reply;
}
