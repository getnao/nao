import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import net from 'node:net';
import path from 'node:path';

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const HYBRID_KEX = 'mlkem768x25519-sha256';
const NISTP384_KEX = 'ecdh-sha2-nistp384';
const GIT_SSH_KEX_ALGORITHMS = `${HYBRID_KEX},${NISTP384_KEX}`;
const FAILING_CLASSICAL_KEX = [
	'curve25519-sha256',
	'ecdh-sha2-nistp256',
	'ecdh-sha2-nistp521',
	'diffie-hellman-group14-sha256',
	'diffie-hellman-group16-sha512',
	'diffie-hellman-group18-sha512',
	'diffie-hellman-group-exchange-sha256',
] as const;

vi.hoisted(() => {
	process.env.MODE = 'test';
	process.env.NAO_MODE = 'self-hosted';
	process.env.NAO_DEFAULT_PROJECT_PATH = '';
	delete process.env.NAO_CONTEXT_SOURCE;
	delete process.env.NAO_CONTEXT_GIT_URL;
	delete process.env.NAO_CONTEXT_GIT_BRANCH;
	delete process.env.NAO_CONTEXT_GIT_SUBPATH;
	delete process.env.NAO_CONTEXT_GIT_TOKEN;
	delete process.env.NAO_CONTEXT_GIT_SSH_KEY;
	delete process.env.NAO_CONTEXT_GIT_PLATFORM;
});

const branchOwnershipMocks = vi.hoisted(() => {
	const owners = new Map<string, string>();
	const reviewRequests = new Map<string, { kind: 'created' | 'link'; url: string }>();
	return {
		owners,
		reviewRequests,
		claimContextBranch: vi.fn(async (projectId: string, branch: string, userId: string) => {
			const key = `${projectId}:${branch}`;
			if (owners.has(key)) {
				return false;
			}
			owners.set(key, userId);
			return true;
		}),
		releaseContextBranch: vi.fn(async (projectId: string, branch: string, userId: string) => {
			const key = `${projectId}:${branch}`;
			if (owners.get(key) === userId) {
				owners.delete(key);
			}
		}),
		getOwnedContextBranches: vi.fn(async (projectId: string, userId: string) => {
			return new Set(
				[...owners]
					.filter(([key, owner]) => key.startsWith(`${projectId}:`) && owner === userId)
					.map(([key]) => key.slice(projectId.length + 1)),
			);
		}),
		isContextBranchOwnedByUser: vi.fn(async (projectId: string, branch: string, userId: string) => {
			return owners.get(`${projectId}:${branch}`) === userId;
		}),
		getContextBranchReviewRequest: vi.fn(async (projectId: string, branch: string, userId: string) => {
			return reviewRequests.get(`${projectId}:${branch}:${userId}`) ?? null;
		}),
		setContextBranchReviewRequest: vi.fn(
			async (
				projectId: string,
				branch: string,
				userId: string,
				reviewRequest: { kind: 'created' | 'link'; url: string },
			) => {
				reviewRequests.set(`${projectId}:${branch}:${userId}`, reviewRequest);
			},
		),
	};
});

const contextConfigMocks = vi.hoisted(() => ({
	getConfig: vi.fn(),
	updateConfig: vi.fn(),
}));

const loggerMocks = vi.hoisted(() => ({
	warn: vi.fn(),
}));

const contextDraftMocks = vi.hoisted(() => ({
	getDraftFile: vi.fn(async () => null),
	saveDraftFile: vi.fn(async () => true),
	deleteDraftFile: vi.fn(async () => undefined),
	deleteDraftFileIfUnchanged: vi.fn(async () => true),
}));

vi.mock('../../src/queries/context-branch-ownership.queries', () => branchOwnershipMocks);
vi.mock('../../src/queries/context-recommendation.queries', () => contextConfigMocks);
vi.mock('../../src/queries/context-draft.queries', () => contextDraftMocks);
vi.mock('../../src/utils/logger', async () => {
	const { redactCredentialedUrls } = await import('../../src/utils/credential-redaction');
	return {
		logger: {
			warn: loggerMocks.warn,
		},
		serializeError: (error: unknown) => ({
			message: redactCredentialedUrls(error instanceof Error ? error.message : String(error)),
		}),
	};
});

import { __reloadEnvForTesting } from '../../src/env';
import {
	getFileTree,
	MAX_CONTEXT_FILE_SIZE,
	readFileContent,
	searchFileContents,
	writeFileContent,
} from '../../src/services/context-explorer.service';
import {
	assertSafeDestructiveWorktreeCommand,
	assertSafeDestructiveWorktreeTarget,
	cleanupContextWorktree,
	commitContextChanges,
	connectContextRepository,
	type ContextExplorerGitContext,
	type ContextRepositoryProvider,
	createContextBranch,
	createContextBranchAndCommit,
	discardAllContextChanges,
	discardContextFileChange,
	disconnectContextRepository,
	ensureContextWorktree,
	getChangedContextFiles,
	getContextFileDiff,
	getContextRepositoryStatus,
	getDeploymentContextSource,
	getHistoricalContextDiffActions,
	getLiveContextUpdateStatus,
	listContextRepositoryBranches,
	normalizeRemote,
	pullContextBranch,
	pullLiveContext,
	readContextChangesPatch,
	resolveContextExplorerGit,
	resolveContextExplorerGitSafely,
	sanitizeContextSourceRepositoryUrl,
	sanitizeLiveContextError,
	switchContextBranch,
	undoLastContextCommit,
	updateContextWorktree,
} from '../../src/services/context-explorer-git.service';
import { pushContextExplorerBranch } from '../../src/services/context-explorer-pr.service';
import {
	GENERIC_GIT_PROVIDER,
	parseGenericRepositoryUrl,
	parseReviewRequestLink,
} from '../../src/services/generic-git';
import { withSharedAccessToken } from '../../src/services/review-request-provider';
import {
	getContextWorktreePath,
	resolveContextRepository,
	validateDeploymentContextSubpath,
} from '../../src/utils/context-repo';
import { getGitOAuthCredential, runGitFetchWithCredentials, runGitWithOAuth } from '../../src/utils/git-oauth';
import {
	baseContext,
	commitAll,
	type ContextGitFixture,
	createContextGitFixture,
	expectLiveUnchanged,
	fileAccess,
	initRepository,
	localProvider,
	runGit,
	snapshot,
	writeFiles,
} from '../helpers/context-git-fixture';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const createTemporaryFolder = useTemporaryFolders();

describe('OAuth Git credentials', () => {
	let originalPath: string | undefined;

	beforeEach(() => {
		originalPath = process.env.PATH;
	});

	afterEach(() => {
		process.env.PATH = originalPath;
		delete process.env.EXPECTED_OAUTH_TOKEN;
	});

	it.each([
		['github', 'x-access-token'],
		['gitlab', 'oauth2'],
	] as const)('uses an ephemeral askpass helper for %s without putting the token in argv', (provider, username) => {
		const root = temporaryRoot();
		const token = `${provider}-oauth-secret`;
		installFakeGit(
			root,
			`#!/bin/sh
user="$("$GIT_ASKPASS" "Username for repository")"
password="$("$GIT_ASKPASS" "Password for repository")"
[ "$password" = "$EXPECTED_OAUTH_TOKEN" ] || exit 2
case "$*" in *"$EXPECTED_OAUTH_TOKEN"*) exit 3 ;; esac
printf '%s|%s' "$user" "$GIT_ASKPASS"
`,
		);
		process.env.EXPECTED_OAUTH_TOKEN = token;

		const [actualUsername, helperPath] = runGitWithOAuth(
			root,
			['fetch', 'https://example.com/nao/context.git'],
			getGitOAuthCredential(provider, token),
		)
			.toString()
			.split('|');

		expect(actualUsername).toBe(username);
		expect(fs.existsSync(helperPath)).toBe(false);
	});

	it('resets configured credential helpers so a stored token cannot replace the askpass token', () => {
		const root = temporaryRoot();
		runGit(root, ['init']);
		runGit(root, ['config', 'credential.helper', 'osxkeychain']);

		const effectiveHelper = runGitWithOAuth(
			root,
			['config', '--get', 'credential.helper'],
			getGitOAuthCredential('github', 'oauth-secret'),
		).toString();

		expect(runGit(root, ['config', '--get', 'credential.helper']).toString()).toBe('osxkeychain\n');
		expect(effectiveHelper).toBe('\n');
	});

	it.each([
		['github', 'x-access-token'],
		['gitlab', 'oauth2'],
		['bitbucket', 'x-token-auth'],
		[null, 'git'],
	] as const)('fetches with a scoped %s deployment token', (platform, expectedUsername) => {
		const root = temporaryRoot();
		const token = 'deployment-secret';
		installFakeGit(
			root,
			`#!/bin/sh
username="$("$GIT_ASKPASS" "Username for repository")"
password="$("$GIT_ASKPASS" "Password for repository")"
printf '%s|%s|%s|%s' "$*" "$username" "$password" "$GIT_ASKPASS"
`,
		);

		const [argv, username, password, helperPath] = runGitFetchWithCredentials(
			root,
			'https://example.com/nao/context.git',
			'main',
			{ platform, token },
		)
			.toString()
			.split('|');

		expect(argv).toBe('fetch --no-tags https://example.com/nao/context.git main');
		expect(argv).not.toContain(token);
		expect(username).toBe(expectedUsername);
		expect(password).toBe(token);
		expect(fs.existsSync(helperPath)).toBe(false);
	});

	it('removes embedded HTTPS credentials from fetch argv and cleans up askpass', () => {
		const root = temporaryRoot();
		installFakeGit(
			root,
			`#!/bin/sh
printf '%s|%s|%s|%s' "$*" "$("$GIT_ASKPASS" "Username")" "$("$GIT_ASKPASS" "Password")" "$GIT_ASKPASS"
`,
		);

		const [argv, username, password, helperPath] = runGitFetchWithCredentials(
			root,
			'https://deploy-user:deploy-secret@example.com/nao/context.git',
			'main',
			{},
		)
			.toString()
			.split('|');

		expect(argv).toBe('fetch --no-tags https://example.com/nao/context.git main');
		expect(argv).not.toContain('deploy-user');
		expect(argv).not.toContain('deploy-secret');
		expect(username).toBe('deploy-user');
		expect(password).toBe('deploy-secret');
		expect(fs.existsSync(helperPath)).toBe(false);
	});

	it('supports credential-free fetches and removes temporary SSH keys', () => {
		const root = temporaryRoot();
		installFakeGit(
			root,
			`#!/bin/sh
printf '%s|%s|%s' "$*" "$GIT_ASKPASS" "$GIT_SSH_COMMAND"
`,
		);

		const [publicArgv, publicAskpass] = runGitFetchWithCredentials(
			root,
			'https://example.com/nao/context.git',
			'main',
			{},
		)
			.toString()
			.split('|');
		const [sshArgv, , sshCommand] = runGitFetchWithCredentials(root, 'git@example.com:nao/context.git', 'main', {
			sshKey: 'private-key',
		})
			.toString()
			.split('|');
		const keyPath = sshCommand.match(/-i '([^']+)'/)?.[1];

		expect(publicArgv).toBe('fetch --no-tags https://example.com/nao/context.git main');
		expect(publicAskpass).toBe('');
		expect(sshArgv).toBe('fetch --no-tags git@example.com:nao/context.git main');
		expect(sshCommand).toBe(`ssh -i '${keyPath}' -o IdentitiesOnly=yes -o KexAlgorithms=${GIT_SSH_KEX_ALGORITHMS}`);
		expect(sshCommand).not.toContain('StrictHostKeyChecking=no');
		expect(keyPath).toBeTruthy();
		expect(fs.existsSync(keyPath ?? '')).toBe(false);
	});

	it.each(['github.com', 'bitbucket.org'] as const)(
		'completes key exchange with %s using the hybrid or P-384',
		async (peer) => {
			const offered = await readPeerKexAlgorithms(peer);
			const peersNeedingClassicalKex = peerNeedsClassicalKex(offered) ? [peer] : [];

			if (peersNeedingClassicalKex.length > 0) {
				expect(peersNeedingClassicalKex).toEqual([peer]);
				expect(GIT_SSH_KEX_ALGORITHMS.split(',')).toContain(smallestFailingKex(offered));
				return;
			}

			expect(peersNeedingClassicalKex).toEqual([]);
			expect(GIT_SSH_KEX_ALGORITHMS).toBe(`${HYBRID_KEX},${NISTP384_KEX}`);
			expect(sshDryRunCompletesKeyExchange(peer)).toBe(true);
		},
	);

	it('redacts OAuth credentials from live Git errors', () => {
		const token = 'oauth-secret';
		const error = sanitizeLiveContextError(
			new Error(`fatal: failed https://oauth2:${token}@gitlab.com/nao/context.git using ${token}`),
			token,
		);

		expect(error.message).not.toContain(token);
		expect(error.message).toContain('[redacted]');
	});

	it('redacts unknown URL credentials independently of the OAuth token', () => {
		const error = sanitizeLiveContextError(
			new Error('fatal: failed https://unknown-user:unknown-pass@example.com/nao/context.git'),
			'separate-oauth-token',
		);

		expect(error.message).toBe('fatal: failed https://[redacted]@example.com/nao/context.git');
		expect(error.message).not.toContain('unknown-user');
		expect(error.message).not.toContain('unknown-pass');
	});
});

describe('deployment context source', () => {
	isolateContextGitState();

	afterEach(() => {
		vi.unstubAllGlobals();
	});

	it.each([
		['https://user:token@host/org/repo.git', 'https://host/org/repo.git'],
		['https://host/org/repo.git', 'https://host/org/repo.git'],
		['https://user:token@host/org/repo.git?access_token=secret#fragment', 'https://host/org/repo.git'],
		['git@host:org/repo.git', 'git@host:org/repo.git'],
	])('sanitizes repository URL %s', (repositoryUrl, expected) => {
		expect(sanitizeContextSourceRepositoryUrl(repositoryUrl)).toBe(expected);
	});

	it.each([
		['ssh-key', { token: 'secret-token', sshKey: 'private-key' }],
		['token', { token: 'secret-token' }],
		['public', {}],
	] as const)('resolves %s authentication', (authMethod, credentials) => {
		setContextSourceEnv(credentials);

		expect(getDeploymentContextSource()?.authMethod).toBe(authMethod);
	});

	it('returns no context source when deployment Git mode is unset', () => {
		setContextSourceEnv({ source: null });

		expect(getDeploymentContextSource()).toBeNull();
	});

	it.each([
		['https://github.com/nao/context.git', 'github.com', 'nao/context'],
		['git@git.example.com:team/context.git', 'git.example.com', 'team/context'],
	])('derives the generic repository from %s', async (url, host, repositoryPath) => {
		setContextSourceEnv({ url, token: 'secret' });

		await expect(resolveContextRepository('project-id')).resolves.toMatchObject({
			provider: 'generic',
			repoFullName: url,
			branch: 'main',
			source: 'deployment',
		});
		expect(parseGenericRepositoryUrl(url)).toMatchObject({ host, repositoryPath });
	});

	it('prefers a connected repository over deployment Git', async () => {
		setContextSourceEnv({ token: 'secret' });
		contextConfigMocks.getConfig.mockResolvedValue({
			repoFullName: 'nao/connected-context',
			repoProvider: 'github',
		});

		await expect(resolveContextRepository('project-id')).resolves.toMatchObject({
			provider: 'github',
			repoFullName: 'nao/connected-context',
			source: 'settings',
		});
	});

	it('keeps an explicit null repository override', async () => {
		setContextSourceEnv({ token: 'secret' });

		await expect(resolveContextRepository('project-id', null)).resolves.toBeNull();
	});

	it.each([
		[{ token: 'secret-token' }, 'secret-token'],
		[{ sshKey: 'private-key' }, ''],
	] as const)('enables generic Git with deployment credentials', async (credentials, expectedToken) => {
		setContextSourceEnv(credentials);

		expect(GENERIC_GIT_PROVIDER.isIntegrationAvailable()).toBe(true);
		await expect(GENERIC_GIT_PROVIDER.getToken('user-1')).resolves.toBe(expectedToken);
	});

	it('keeps a public deployment repository read-only', async () => {
		setContextSourceEnv({});

		expect(GENERIC_GIT_PROVIDER.isIntegrationAvailable()).toBe(false);
		await expect(GENERIC_GIT_PROVIDER.getToken('user-1')).resolves.toBeNull();
	});

	it('uses x-token-auth automatically for Bitbucket Git authentication', () => {
		setContextSourceEnv({
			url: 'https://bitbucket.org/nao/context.git',
			token: 'repository-access-token',
		});

		expect(
			GENERIC_GIT_PROVIDER.authenticatedRepoUrl(
				'repository-access-token',
				'https://bitbucket.org/nao/context.git',
			),
		).toBe('https://x-token-auth:repository-access-token@bitbucket.org/nao/context.git');
	});

	it('uses bearer authentication for the Bitbucket API', async () => {
		setContextSourceEnv({
			url: 'https://bitbucket.org/nao/context.git',
			token: 'repository-access-token',
		});
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					links: { html: { href: 'https://bitbucket.org/nao/context/pull-requests/1' } },
				}),
				{ status: 201 },
			),
		);
		vi.stubGlobal('fetch', fetchMock);

		await GENERIC_GIT_PROVIDER.openReviewRequest(
			'repository-access-token',
			'https://bitbucket.org/nao/context.git',
			{
				title: 'Update context',
				head: 'nao/test',
				base: 'main',
				body: '- Update context',
				requester: { name: 'Test User', email: 'test@example.com' },
				pushOutput: '',
			},
		);

		expect(fetchMock).toHaveBeenCalledWith(
			'https://api.bitbucket.org/2.0/repositories/nao/context/pullrequests',
			expect.objectContaining({
				headers: expect.objectContaining({ Authorization: 'Bearer repository-access-token' }),
			}),
		);
	});

	it('uses embedded Bitbucket credentials for Git and API authentication', async () => {
		const repositoryUrl = 'https://user%40example.com:api-token@bitbucket.org/nao/context.git';
		setContextSourceEnv({
			url: repositoryUrl,
		});
		const fetchMock = vi.fn().mockResolvedValue(
			new Response(
				JSON.stringify({
					links: { html: { href: 'https://bitbucket.org/nao/context/pull-requests/1' } },
				}),
				{ status: 201 },
			),
		);
		vi.stubGlobal('fetch', fetchMock);

		expect(GENERIC_GIT_PROVIDER.isIntegrationAvailable()).toBe(true);
		await expect(GENERIC_GIT_PROVIDER.getToken('user-1')).resolves.toBe('');
		expect(getDeploymentContextSource()?.authMethod).toBe('token');
		expect(GENERIC_GIT_PROVIDER.authenticatedRepoUrl('', repositoryUrl)).toBe(repositoryUrl);

		await GENERIC_GIT_PROVIDER.openReviewRequest('', repositoryUrl, {
			title: 'Update context',
			head: 'nao/test',
			base: 'main',
			body: '- Update context',
			requester: { name: 'Test User', email: 'test@example.com' },
			pushOutput: '',
		});

		expect(fetchMock).toHaveBeenCalledWith(
			'https://api.bitbucket.org/2.0/repositories/nao/context/pullrequests',
			expect.objectContaining({
				headers: expect.objectContaining({
					Authorization: `Basic ${Buffer.from('user@example.com:api-token').toString('base64')}`,
				}),
			}),
		);
	});

	it('skips the Bitbucket API when no API credential is available', async () => {
		const reviewLink = 'https://bitbucket.org/nao/context/pull-requests/new?source=nao/test';
		const fetchMock = vi.fn();
		vi.stubGlobal('fetch', fetchMock);

		await expect(
			GENERIC_GIT_PROVIDER.openReviewRequest('', 'git@bitbucket.org:nao/context.git', {
				title: 'Update context',
				head: 'nao/test',
				base: 'main',
				body: '- Update context',
				requester: { name: 'Test User', email: 'test@example.com' },
				pushOutput: `remote: Create pull request:\nremote:   ${reviewLink}`,
			}),
		).resolves.toEqual({ kind: 'link', url: reviewLink });
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('discovers and stores a Bitbucket pull request before using the saved creation link', async () => {
		setContextSourceEnv({
			url: 'https://bitbucket.org/nao/context.git',
			token: 'repository-access-token',
		});
		const key = 'project-id:nao/test:user-1';
		branchOwnershipMocks.reviewRequests.set(key, {
			kind: 'link',
			url: 'https://bitbucket.org/nao/context/pull-requests/new?source=nao/test',
		});
		const created = {
			kind: 'created' as const,
			url: 'https://bitbucket.org/nao/context/pull-requests/42',
		};
		const fetchMock = vi
			.fn()
			.mockResolvedValue(
				new Response(JSON.stringify({ values: [{ links: { html: { href: created.url } } }] }), { status: 200 }),
			);
		vi.stubGlobal('fetch', fetchMock);
		const args = {
			token: 'repository-access-token',
			repoFullName: 'https://bitbucket.org/nao/context.git',
			branch: 'nao/test',
			projectId: 'project-id',
			userId: 'user-1',
		};

		await expect(GENERIC_GIT_PROVIDER.findOpenReviewRequest(args)).resolves.toEqual(created);
		await expect(GENERIC_GIT_PROVIDER.findOpenReviewRequest(args)).resolves.toEqual(created);

		expect(fetchMock).toHaveBeenCalledOnce();
		const lookupUrl = new URL(fetchMock.mock.calls[0][0] as string);
		expect(lookupUrl.searchParams.get('q')).toBe('source.branch.name="nao/test"');
		expect(lookupUrl.searchParams.get('state')).toBe('OPEN');
		expect(branchOwnershipMocks.reviewRequests.get(key)).toEqual(created);
	});

	it.each([
		{
			label: 'an SSH remote on the GitHub Enterprise host',
			url: 'ssh://git@ghe.example.com/nao/context.git',
			baseUrl: 'https://ghe.example.com',
			apiUrl: undefined,
			expectedApiUrl: 'https://ghe.example.com/api/v3',
		},
		{
			label: 'a GitHub Enterprise remote with an API override',
			url: 'https://ghe.example.com/nao/context.git',
			baseUrl: 'https://ghe.example.com',
			apiUrl: 'https://api.ghe.example.com',
			expectedApiUrl: 'https://api.ghe.example.com',
		},
		{
			label: 'an SSH shorthand remote with a GitHub Enterprise base on a custom port',
			url: 'git@ghe.example.com:nao/context.git',
			baseUrl: 'https://ghe.example.com:8443',
			apiUrl: undefined,
			expectedApiUrl: 'https://ghe.example.com:8443/api/v3',
		},
		{
			label: 'an HTTPS remote on another port of the GitHub Enterprise host',
			url: 'https://ghe.example.com:9443/nao/context.git',
			baseUrl: 'https://ghe.example.com:8443',
			apiUrl: 'https://api.ghe.example.com',
			expectedApiUrl: 'https://ghe.example.com:9443/api/v3',
		},
		{
			label: 'a github.com remote with an API override',
			url: 'https://github.com/nao/context.git',
			baseUrl: undefined,
			apiUrl: 'https://proxy.example.com/github',
			expectedApiUrl: 'https://proxy.example.com/github',
		},
		{
			label: 'a github.com remote alongside a GitHub Enterprise setup',
			url: 'https://github.com/nao/context.git',
			baseUrl: 'https://ghe.example.com',
			apiUrl: 'https://api.ghe.example.com',
			expectedApiUrl: 'https://api.github.com',
		},
	])(
		'looks up GitHub pull requests for $label on the matching API',
		async ({ url, baseUrl, apiUrl, expectedApiUrl }) => {
			for (const [name, value] of [
				['GITHUB_BASE_URL', baseUrl],
				['GITHUB_API_URL', apiUrl],
			] as const) {
				if (value) {
					process.env[name] = value;
				} else {
					delete process.env[name];
				}
			}
			setContextSourceEnv({ url, token: 'repository-access-token' });
			const fetchMock = vi.fn().mockResolvedValue(Response.json([]));
			vi.stubGlobal('fetch', fetchMock);

			await GENERIC_GIT_PROVIDER.findOpenReviewRequest({
				token: 'repository-access-token',
				repoFullName: url,
				branch: 'nao/test',
				projectId: 'project-id',
				userId: 'user-1',
			});

			expect(fetchMock).toHaveBeenCalledOnce();
			expect(fetchMock.mock.calls[0][0]).toMatch(new RegExp(`^${expectedApiUrl}/repos/nao/context/pulls\\?`));
		},
	);

	it('uses the saved review link when Bitbucket pull request lookup fails', async () => {
		setContextSourceEnv({
			url: 'https://bitbucket.org/nao/context.git',
			token: 'repository-access-token',
		});
		const stored = {
			kind: 'link' as const,
			url: 'https://bitbucket.org/nao/context/pull-requests/new?source=nao/test',
		};
		branchOwnershipMocks.reviewRequests.set('project-id:nao/test:user-1', stored);
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network unavailable')));

		await expect(
			GENERIC_GIT_PROVIDER.findOpenReviewRequest({
				token: 'repository-access-token',
				repoFullName: 'https://bitbucket.org/nao/context.git',
				branch: 'nao/test',
				projectId: 'project-id',
				userId: 'user-1',
			}),
		).resolves.toEqual(stored);
	});

	it.each([
		[
			'github',
			'remote: Create a pull request for nao/test by visiting:\nremote:   https://github.com/nao/context/pull/new/nao/test',
			'https://github.com/nao/context/pull/new/nao/test',
		],
		[
			'gitlab',
			'remote: View merge request for nao/test:\nremote:   https://gitlab.com/nao/context/-/merge_requests/new?merge_request[source_branch]=nao/test',
			'https://gitlab.com/nao/context/-/merge_requests/new?merge_request[source_branch]=nao/test',
		],
		[
			'bitbucket',
			'remote: Create pull request for nao/test:\nremote:   https://bitbucket.org/nao/context/pull-requests/new?source=nao/test',
			'https://bitbucket.org/nao/context/pull-requests/new?source=nao/test',
		],
		[
			'self-hosted HTTP',
			'remote: Create merge request:\nremote:   http://git.example.com/nao/context/merge_requests/new?source=nao/test',
			'http://git.example.com/nao/context/merge_requests/new?source=nao/test',
		],
	])('parses the %s review link from push output', (_platform, output, expected) => {
		expect(parseReviewRequestLink(output)).toBe(expected);
	});

	it('returns no review link when push output has none', () => {
		expect(
			parseReviewRequestLink('To github.com:nao/context.git\n * [new branch] nao/test -> nao/test'),
		).toBeNull();
	});

	it('falls back to the pushed review link when the platform API fails', async () => {
		setContextSourceEnv({ token: 'push-only-token' });
		vi.stubGlobal('fetch', vi.fn().mockRejectedValue(new Error('network unavailable')));
		const link = 'https://github.com/nao/context/pull/new/nao/test';

		await expect(
			GENERIC_GIT_PROVIDER.openReviewRequest('push-only-token', 'https://github.com/nao/context.git', {
				title: 'Update context',
				head: 'nao/test',
				base: 'main',
				body: '- Update context',
				requester: { name: 'Test User', email: 'test@example.com' },
				pushOutput: `remote: Create a pull request by visiting:\nremote:   ${link}`,
			}),
		).resolves.toEqual({ kind: 'link', url: link, apiRefused: true });
		expect(loggerMocks.warn).toHaveBeenCalledWith(
			'Git platform API could not create a review request after the branch was pushed.',
			expect.objectContaining({
				context: expect.objectContaining({
					error: { message: 'network unavailable' },
				}),
			}),
		);
	});

	it('includes context source details when no write credential is configured', async () => {
		setContextSourceEnv({
			url: 'https://github.com/nao/context.git',
			branch: 'production',
			subpath: 'projects/analytics',
		});

		const context = { ...baseContext(process.cwd()), configOverride: undefined, token: null };
		const status = await getContextRepositoryStatus(context);

		expect(status).toMatchObject({
			managedByContextSource: true,
			gitUnavailableReason: 'no-token',
			gitUnavailableMessage:
				'Add NAO_CONTEXT_GIT_TOKEN or NAO_CONTEXT_GIT_SSH_KEY to edit and propose context changes.',
			contextSource: {
				repositoryUrl: 'https://github.com/nao/context.git',
				platform: 'github',
				branch: 'production',
				subpath: 'projects/analytics',
				authMethod: 'public',
			},
		});
	});

	it('allows disconnecting a connected repository during deployment Git', async () => {
		setContextSourceEnv({});
		const updateConfig = vi.fn();

		await expect(
			disconnectContextRepository(baseContext(process.cwd()), { updateConfig }),
		).resolves.toBeUndefined();
		expect(updateConfig).toHaveBeenCalledWith('project-id', {
			repoFullName: null,
			repoProvider: null,
		});
	});
});

describe('live deployment context updates', { timeout: 15_000 }, () => {
	isolateContextGitState();

	it('rejects a configured context subfolder that is missing', async () => {
		const fixture = createBareOriginCloneFixture();
		setContextSourceEnv({
			url: fixture.bare,
			branch: 'main',
			subpath: 'example',
			sshKey: 'deployment-key',
		});
		fixture.context = {
			...baseContext(fixture.live),
			configOverride: undefined,
			token: '',
			providerOverride: localProvider(fixture.bare, fixture.bare),
		};

		await expect(resolveContextExplorerGit(fixture.context)).resolves.toMatchObject({
			status: 'unavailable',
			reason: 'project-not-found',
			message: 'The configured context subfolder "example" was not found in the repository.',
		});
		expect(getLiveContextUpdateStatus(fixture.live)).toMatchObject({
			available: false,
			unavailableReason: 'The configured context subfolder "example" was not found in the repository.',
			configurationError: 'The configured context subfolder "example" was not found in the repository.',
		});
		const liveCommit = headCommit(fixture.live);
		writeRemoteChange(fixture, 'project/context.md', 'must not be pulled\n');

		expect(() => pullLiveContext(fixture.live)).toThrow(
			'The configured context subfolder "example" was not found in the repository.',
		);
		expect(headCommit(fixture.live)).toBe(liveCommit);
	});

	it('rejects a configured context subfolder without a tracked nao config', () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: root\n',
			'example/context.md': 'context\n',
		});

		expect(() => validateDeploymentContextSubpath(fixture.seed, 'example')).toThrow(
			'No tracked nao_config.yaml was found in the configured context subfolder "example".',
		);
	});

	it.each([
		[undefined, '', { 'nao_config.yaml': 'name: root\n' }],
		['///', '', { 'nao_config.yaml': 'name: root\n' }],
		['example', 'example', { 'example/nao_config.yaml': 'name: example\n' }],
	] as const)('accepts configured context subpath %s', (configuredSubpath, expectedPrefix, files) => {
		const fixture = createFixture(files);

		expect(validateDeploymentContextSubpath(fixture.seed, configuredSubpath)).toBe(expectedPrefix);
	});

	it('fast-forwards the live checkout and reports context-only file stats', () => {
		const fixture = createBareOriginCloneFixture();
		setProjectDeploymentEnv(fixture);
		const oldCommit = headCommit(fixture.live);
		fs.writeFileSync(path.join(fixture.seed, 'project', 'context.md'), 'updated context\nsecond line\n');
		fs.writeFileSync(path.join(fixture.seed, 'project', 'binary.dat'), Buffer.from([0, 1, 2, 3]));
		fs.writeFileSync(path.join(fixture.seed, 'outside.md'), 'not part of this nao project\n');
		commitAll(fixture.seed, 'update deployed context');
		runGit(fixture.seed, ['push', fixture.bare, 'main']);

		const result = pullLiveContext(fixture.live);

		expect(result).toMatchObject({
			changed: true,
			oldCommit,
			newCommit: headCommit(fixture.seed),
			files: [
				{ path: '/binary.dat', additions: null, deletions: null },
				{ path: '/context.md', additions: 2, deletions: 1 },
			],
		});
		expect(new Date(result.checkedAt).toISOString()).toBe(result.checkedAt);
		expect(result.files.some((file) => file.path === '/outside.md')).toBe(false);
		expect(getLiveContextUpdateStatus(fixture.live)).toMatchObject({
			enabled: true,
			available: true,
			configuredBranch: 'main',
			lastCheckedAt: expect.any(String),
		});
	});

	it('returns already-up-to-date semantics when the live commit does not change', () => {
		const fixture = createBareOriginCloneFixture();
		setProjectDeploymentEnv(fixture);
		const commit = headCommit(fixture.live);

		expect(pullLiveContext(fixture.live)).toMatchObject({
			changed: false,
			oldCommit: commit,
			newCommit: commit,
			files: [],
		});
	});

	it('rejects updates outside Git deployment mode and from the wrong live branch', () => {
		const fixture = createBareOriginCloneFixture();
		setContextSourceEnv({ source: null });

		expect(() => pullLiveContext(fixture.live)).toThrow(
			'Live context updates are only available when NAO_CONTEXT_SOURCE is set to git.',
		);

		setProjectDeploymentEnv(fixture);
		runGit(fixture.live, ['switch', '-c', 'other']);

		expect(() => pullLiveContext(fixture.live)).toThrow(
			'The live checkout is on "other", not the configured "main" branch.',
		);
	});

	it('rejects a mismatched deployment origin before fetching', () => {
		const fixture = createBareOriginCloneFixture();
		setContextSourceEnv({
			url: path.join(fixture.root, 'different.git'),
			branch: 'main',
			subpath: 'project',
		});
		const commit = headCommit(fixture.live);

		expect(getLiveContextUpdateStatus(fixture.live)).toMatchObject({
			available: false,
			unavailableReason: "The configured repository does not match the live project's Git repository.",
		});
		expect(() => pullLiveContext(fixture.live)).toThrow(
			"The configured repository does not match the live project's Git repository.",
		);
		expect(headCommit(fixture.live)).toBe(commit);
	});

	it('accepts equivalent deployment origins with different URL forms and credentials', () => {
		const fixture = createLocalCloneFixture();
		runGit(fixture.live, ['remote', 'set-url', 'origin', 'git@github.com:nao/context.git']);
		setContextSourceEnv({
			url: 'https://deploy-user:deploy-secret@github.com/nao/context.git',
			branch: 'main',
			subpath: 'project',
		});

		expect(getLiveContextUpdateStatus(fixture.live)).toMatchObject({
			available: true,
			unavailableReason: null,
		});
	});

	it('redacts deployment credentials from fetch errors and removes askpass', () => {
		const fixture = createLocalCloneFixture();
		const repositoryUrl = 'https://deploy-user:deploy-secret@example.com/nao/context.git';
		const publicUrl = 'https://example.com/nao/context.git';
		runGit(fixture.live, ['remote', 'set-url', 'origin', publicUrl]);
		setContextSourceEnv({ url: repositoryUrl, branch: 'main', subpath: 'project' });
		const capturePath = path.join(fixture.root, 'askpass-path');
		const realGit = execFileSync('sh', ['-c', 'command -v git']).toString().trim();
		installFakeGit(
			fixture.root,
			`#!/bin/sh
if [ "$1" = "fetch" ]; then
  printf '%s' "$GIT_ASKPASS" > "$CAPTURE_ASKPASS_PATH"
  password="$("$GIT_ASKPASS" "Password")"
  printf 'fatal: rejected %s for %s\\n' "$password" "$*" >&2
  exit 1
fi
exec '${realGit.replaceAll("'", "'\\''")}' "$@"
`,
		);
		process.env.CAPTURE_ASKPASS_PATH = capturePath;

		let error: Error | null = null;
		try {
			pullLiveContext(fixture.live);
		} catch (caught) {
			error = caught as Error;
		}
		const helperPath = fs.readFileSync(capturePath, 'utf8');

		expect(error?.message).not.toContain('deploy-user');
		expect(error?.message).not.toContain('deploy-secret');
		expect(error?.message).toContain('[redacted]');
		expect(fs.existsSync(helperPath)).toBe(false);
	});

	it('waits for confirmation before moving a linked default worktree to live HEAD', async () => {
		const fixture = createBareOriginCloneFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);
		setProjectDeploymentEnv(fixture);
		const repo = await ensureContextWorktree(fixture.context);
		const liveCommit = headCommit(fixture.live);
		writeRemoteChange(fixture, 'project/context.md', 'fetched but not pulled\n');
		runGit(fixture.live, ['fetch', 'origin', 'main']);
		const remoteCommit = gitOutput(fixture.live, ['rev-parse', 'origin/main']);

		expect(remoteCommit).not.toBe(liveCommit);
		await ensureContextWorktree(fixture.context);
		expect(headCommit(repo.worktreeRoot)).toBe(liveCommit);

		const pull = pullLiveContext(fixture.live);
		await ensureContextWorktree(fixture.context);

		expect(pull.newCommit).toBe(remoteCommit);
		expect(headCommit(repo.worktreeRoot)).toBe(liveCommit);

		await updateContextWorktree(fixture.context);

		expect(headCommit(repo.worktreeRoot)).toBe(remoteCommit);
	});

	it('updates only the confirmed user worktree after the live pull', async () => {
		const fixture = createBareOriginCloneFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);
		const cleanContext = fixture.context;
		const dirtyContext = { ...fixture.context, userId: 'dirty-user' };
		const branchContext = { ...fixture.context, userId: 'branch-user' };
		const cleanRepo = await ensureContextWorktree(cleanContext);
		const dirtyRepo = await ensureContextWorktree(dirtyContext);
		const branchRepo = await ensureContextWorktree(branchContext);
		fs.writeFileSync(path.join(dirtyRepo.worktreeRoot, 'project', 'context.md'), 'uncommitted work\n');
		await createContextBranch(branchContext, 'nao/personal');
		const oldCommit = headCommit(cleanRepo.worktreeRoot);
		setProjectDeploymentEnv(fixture);
		writeRemoteChange(fixture, 'project/context.md', 'new deployed context\n');

		const pull = pullLiveContext(fixture.live);
		await ensureContextWorktree(cleanContext);
		await ensureContextWorktree(dirtyContext);
		await ensureContextWorktree(branchContext);

		expect(pull.changed).toBe(true);
		expect(headCommit(cleanRepo.worktreeRoot)).toBe(oldCommit);
		expect(headCommit(dirtyRepo.worktreeRoot)).toBe(oldCommit);
		expect(fs.readFileSync(path.join(dirtyRepo.worktreeRoot, 'project', 'context.md'), 'utf8')).toBe(
			'uncommitted work\n',
		);
		expect(currentBranch(branchRepo.worktreeRoot)).toBe('nao/personal');
		expect(headCommit(branchRepo.worktreeRoot)).toBe(oldCommit);

		await updateContextWorktree(cleanContext);

		expect(headCommit(cleanRepo.worktreeRoot)).toBe(pull.newCommit);
		expect(headCommit(dirtyRepo.worktreeRoot)).toBe(oldCommit);
		expect(headCommit(branchRepo.worktreeRoot)).toBe(oldCommit);
	});

	it('waits for confirmation before updating a standalone deployment worktree', async () => {
		const fixture = createBareOriginCloneFixture();
		setProjectDeploymentEnv(fixture);
		fixture.context = {
			...baseContext(fixture.live),
			configOverride: undefined,
			token: '',
			providerOverride: localProvider(fixture.bare, fixture.bare),
		};
		const repo = await ensureContextWorktree(fixture.context);
		const oldCommit = headCommit(repo.worktreeRoot);
		writeRemoteChange(fixture, 'project/context.md', 'standalone update\n');

		const pull = pullLiveContext(fixture.live);
		await ensureContextWorktree(fixture.context);

		expect(pull.newCommit).not.toBe(oldCommit);
		expect(headCommit(repo.worktreeRoot)).toBe(oldCommit);
		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			fileExplorerUpdate: { updateNeeded: true, switchNeeded: true, branch: 'main' },
		});

		await updateContextWorktree(fixture.context);

		expect(headCommit(repo.worktreeRoot)).toBe(pull.newCommit);
	});
});

describe('OAuth live context updates', { timeout: 15_000 }, () => {
	isolateContextGitState();

	beforeEach(() => {
		setContextSourceEnv({ source: null });
	});

	it.each(['github', 'gitlab'] as const)(
		'clones a non-Git root project with the invoking %s credential and keeps a public origin',
		async (providerName) => {
			const fixture = createFixture();
			const provider = localProvider(fixture.bare, fixture.bare);
			fixture.context = {
				...fixture.context,
				configOverride: { provider: providerName, repoFullName: 'nao/context' },
				providerOverride: provider,
				token: `${providerName}-oauth-secret`,
			};
			fs.writeFileSync(path.join(fixture.live, 'live-only.md'), 'not preserved\n');

			const result = await pullLiveContext(fixture.context);

			expect(result).toMatchObject({
				changed: true,
				oldCommit: null,
				configuredBranch: 'main',
				files: expect.arrayContaining([
					{ path: '/context.md', additions: 1, deletions: 0 },
					{ path: '/nao_config.yaml', additions: 1, deletions: 0 },
				]),
			});
			expect(fs.readFileSync(path.join(fixture.live, 'context.md'), 'utf8')).toBe('repository content\n');
			expect(fs.existsSync(path.join(fixture.live, '.git'))).toBe(true);
			expect(gitOutput(fixture.live, ['remote', 'get-url', 'origin'])).toBe(fixture.bare);
			expect(fs.existsSync(path.join(fixture.live, 'live-only.md'))).toBe(false);
			expect(JSON.stringify(result)).not.toContain(`${providerName}-oauth-secret`);
		},
	);

	it('shows the OAuth update status and repository link without deployment Git', async () => {
		const fixture = createFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);

		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			liveContextRepository: { repositoryUrl: 'https://github.com/nao/context.git', platform: 'github' },
			liveContextUpdate: {
				enabled: true,
				available: true,
				configuredBranch: 'main',
			},
		});
	});

	it('explains missing OAuth credentials and wrong live branches in status', async () => {
		const fixture = createFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);

		await expect(getContextRepositoryStatus({ ...fixture.context, token: null })).resolves.toMatchObject({
			liveContextUpdate: {
				enabled: true,
				available: false,
				unavailableReason: 'Connect your GitHub account before updating live context files.',
			},
		});

		await pullLiveContext(fixture.context);
		runGit(fixture.live, ['switch', '-c', 'other']);
		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			liveContextUpdate: {
				enabled: true,
				available: false,
				configuredBranch: 'main',
				unavailableReason: 'The live checkout is on "other", not the repository default "main" branch.',
			},
		});
	});

	it('leaves the original project untouched when staged project validation fails', async () => {
		const fixture = createFixture({ 'context.md': 'repository content\n' });
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);
		const before = snapshot(fixture.live);

		await expect(pullLiveContext(fixture.context)).rejects.toThrow(
			'No tracked nao_config.yaml was found in the connected repository.',
		);

		expect(snapshot(fixture.live)).toEqual(before);
		expect(fs.existsSync(path.join(fixture.live, '.git'))).toBe(false);
	});

	it('rejects unsafe non-Git targets before cloning', async () => {
		const fixture = createFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);
		fs.rmSync(path.join(fixture.live, 'nao_config.yaml'));
		const before = snapshot(fixture.live);

		await expect(pullLiveContext(fixture.context)).rejects.toThrow(
			'The live project folder must contain its expected nao_config.yaml before replacement.',
		);
		expect(snapshot(fixture.live)).toEqual(before);
	});

	it('fast-forwards a matching origin, reports the full range, and handles a no-op', async () => {
		const fixture = createFixture();
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);
		const initial = await pullLiveContext(fixture.context);
		writeRemoteChange(fixture, 'context.md', 'updated\nsecond line\n');

		const updated = await pullLiveContext(fixture.context);
		const noOp = await pullLiveContext(fixture.context);

		expect(updated).toMatchObject({
			changed: true,
			oldCommit: initial.newCommit,
			files: [{ path: '/context.md', additions: 2, deletions: 1 }],
		});
		expect(noOp).toMatchObject({
			changed: false,
			oldCommit: updated.newCommit,
			newCommit: updated.newCommit,
			files: [],
		});
	});

	it('rejects the wrong branch, divergence, local conflicts, and a mismatched origin', async () => {
		const wrongBranch = createFixture();
		wrongBranch.context.providerOverride = localProvider(wrongBranch.bare, wrongBranch.bare);
		await pullLiveContext(wrongBranch.context);
		runGit(wrongBranch.live, ['switch', '-c', 'other']);
		await expect(pullLiveContext(wrongBranch.context)).rejects.toThrow(
			'The live checkout is on "other", not the repository default "main" branch.',
		);

		const divergent = createFixture();
		divergent.context.providerOverride = localProvider(divergent.bare, divergent.bare);
		await pullLiveContext(divergent.context);
		fs.writeFileSync(path.join(divergent.live, 'local.md'), 'local\n');
		commitAll(divergent.live, 'local commit');
		writeRemoteChange(divergent, 'context.md', 'remote divergence\n');
		await expect(pullLiveContext(divergent.context)).rejects.toThrow(
			'The live context branch has diverged and cannot be updated with a fast-forward pull.',
		);

		const dirty = createFixture();
		dirty.context.providerOverride = localProvider(dirty.bare, dirty.bare);
		await pullLiveContext(dirty.context);
		fs.writeFileSync(path.join(dirty.live, 'context.md'), 'local dirty\n');
		writeRemoteChange(dirty, 'context.md', 'remote dirty\n');
		await expect(pullLiveContext(dirty.context)).rejects.toThrow(
			'The live context has local changes that would be overwritten by this update.',
		);

		const mismatched = createLocalCloneFixture();
		const selected = createFixture();
		mismatched.context.providerOverride = localProvider(selected.bare, selected.bare);
		await expect(pullLiveContext(mismatched.context)).rejects.toThrow(
			"The selected repository does not match the live project's Git repository.",
		);
		expect(fs.existsSync(mismatched.live)).toBe(true);
	});

	it('keeps a nested project at the same path through a restart-style resolution', async () => {
		const fixture = createFixture({
			'analytics/nao_config.yaml': 'name: analytics\n',
			'analytics/context.md': 'nested context\n',
		});
		fixture.context.providerOverride = localProvider(fixture.bare, fixture.bare);

		const first = await pullLiveContext(fixture.context);
		const restartedContext = { ...fixture.context };
		const second = await pullLiveContext(restartedContext);

		expect(first.oldCommit).toBeNull();
		expect(fs.lstatSync(fixture.live).isSymbolicLink()).toBe(true);
		expect(fs.readFileSync(path.join(fixture.live, 'context.md'), 'utf8')).toBe('nested context\n');
		expect(fs.realpathSync(fixture.live)).toContain(
			path.join('.nao', 'live-repositories', 'project-id', 'repository', 'analytics'),
		);
		expect(second).toMatchObject({ changed: false, oldCommit: first.newCommit, newCommit: first.newCommit });
	});

	it('refreshes independent worktree refs without changing feature branches or dirty files', async () => {
		const fixture = createFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const clean = await ensureContextWorktree(fixture.context);
		const dirtyContext = { ...fixture.context, userId: 'dirty-user' };
		const branchContext = { ...fixture.context, userId: 'branch-user' };
		const dirty = await ensureContextWorktree(dirtyContext);
		const branch = await ensureContextWorktree(branchContext);
		const oldCommit = headCommit(clean.worktreeRoot);
		await createContextBranch(branchContext, 'nao/personal');
		await createContextBranch(dirtyContext, 'nao/dirty');
		fs.writeFileSync(path.join(dirty.worktreeRoot, 'context.md'), 'dirty\n');
		writeRemoteChange(fixture, 'context.md', 'new live context\n');

		const result = await pullLiveContext(fixture.context);

		expect(currentBranch(clean.worktreeRoot)).toBe('HEAD');
		expect(headCommit(clean.worktreeRoot)).toBe(result.newCommit);
		expect(gitOutput(clean.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(result.newCommit);
		expect(currentBranch(branch.worktreeRoot)).toBe('nao/personal');
		expect(headCommit(branch.worktreeRoot)).toBe(oldCommit);
		expect(gitOutput(branch.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(result.newCommit);
		await expect(getContextRepositoryStatus(branchContext)).resolves.toMatchObject({
			fileExplorerUpdate: { updateNeeded: false, switchNeeded: true, branch: 'main' },
		});
		await expect(
			getHistoricalContextDiffActions(branchContext, [{ fromCommit: oldCommit, toCommit: result.newCommit }]),
		).resolves.toEqual(['switch']);
		expect(currentBranch(dirty.worktreeRoot)).toBe('nao/dirty');
		expect(headCommit(dirty.worktreeRoot)).toBe(oldCommit);
		expect(gitOutput(dirty.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(result.newCommit);
		expect(fs.readFileSync(path.join(dirty.worktreeRoot, 'context.md'), 'utf8')).toBe('dirty\n');
		await expect(
			getHistoricalContextDiffActions(dirtyContext, [{ fromCommit: oldCommit, toCommit: result.newCommit }]),
		).resolves.toEqual(['blocked']);
	});

	it('rechecks the current branch after refreshing independent refs', async () => {
		const fixture = createFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const repo = await ensureContextWorktree(fixture.context);
		const oldCommit = headCommit(repo.worktreeRoot);
		writeRemoteChange(fixture, 'context.md', 'new live context\n');
		const authenticatedRepoUrl = vi.spyOn(provider, 'authenticatedRepoUrl').mockImplementation(() => {
			runGit(repo.worktreeRoot, ['switch', '-c', 'during-fetch']);
			return fixture.bare;
		});

		const result = await pullLiveContext(fixture.context);

		expect(authenticatedRepoUrl).toHaveBeenCalledOnce();
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(result.newCommit);
		expect(currentBranch(repo.worktreeRoot)).toBe('during-fetch');
		expect(headCommit(repo.worktreeRoot)).toBe(oldCommit);
	});

	it('does not fetch a linked worktree when shared refs already match live HEAD', async () => {
		const fixture = createBareOriginCloneFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const repo = await ensureContextWorktree(fixture.context);
		writeRemoteChange(fixture, 'project/context.md', 'new linked context\n');
		const authenticatedRepoUrl = vi.spyOn(provider, 'authenticatedRepoUrl');

		const result = await pullLiveContext(fixture.context);

		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(result.newCommit);
		expect(headCommit(repo.worktreeRoot)).toBe(result.newCommit);
		expect(authenticatedRepoUrl).not.toHaveBeenCalled();
	});
});

describe('repository remote normalization', () => {
	it('matches SSH shorthand to HTTPS', () => {
		expect(normalizeRemote('git@github.com:nao/context.git')).toBe(
			normalizeRemote('https://github.com/nao/context'),
		);
	});

	it('preserves numeric path segments in SSH shorthand', () => {
		expect(normalizeRemote('git@host:2222/owner/repo.git')).toBe('host/2222/owner/repo');
		expect(normalizeRemote('git@host:2222/owner/repo.git')).not.toBe(normalizeRemote('git@host:owner/repo.git'));
	});

	it('keeps SSH shorthand numeric paths distinct from SSH URL ports', () => {
		expect(normalizeRemote('git@host:2222/owner/repo.git')).not.toBe(
			normalizeRemote('ssh://git@host:2222/owner/repo.git'),
		);
	});

	it('keeps different repositories distinct', () => {
		expect(normalizeRemote('git@github.com:nao/context.git')).not.toBe(
			normalizeRemote('https://github.com/nao/other.git'),
		);
	});

	it('keeps different non-default ports distinct', () => {
		expect(normalizeRemote('https://github.com:8443/nao/context.git')).not.toBe(
			normalizeRemote('https://github.com:9443/nao/context.git'),
		);
	});

	it('ignores an explicit default HTTPS port', () => {
		expect(normalizeRemote('https://github.com:443/nao/context.git')).toBe(
			normalizeRemote('https://github.com/nao/context'),
		);
	});

	it('ignores URL credentials', () => {
		expect(normalizeRemote('https://user:token@github.com:8443/nao/context.git/')).toBe(
			normalizeRemote('https://github.com:8443/nao/context'),
		);
	});

	it('keeps non-default SSH ports distinct from unported HTTPS', () => {
		expect(normalizeRemote('ssh://git@github.com:2222/nao/context.git')).not.toBe(
			normalizeRemote('https://github.com/nao/context'),
		);
	});

	it('matches equivalent SSH URLs with the same non-default port', () => {
		expect(normalizeRemote('ssh://git:secret@github.com:2222/nao/context.git/')).toBe(
			normalizeRemote('ssh://github.com:2222/nao/context'),
		);
	});

	it('keeps different non-default SSH ports distinct', () => {
		expect(normalizeRemote('ssh://git@github.com:2222/nao/context.git')).not.toBe(
			normalizeRemote('ssh://git@github.com:2223/nao/context.git'),
		);
	});
});

describe('context explorer worktrees', { timeout: 15_000 }, () => {
	isolateContextGitState();

	beforeEach(() => {
		setContextSourceEnv({ source: null });
		contextConfigMocks.updateConfig.mockResolvedValue(undefined);
	});

	it('clones into the derived worktree and never changes the live folder', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);

		const repo = await ensureContextWorktree(fixture.context);
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'worktree edit\n', file.hash, access);

		expect(repo.worktreeRoot).toBe(path.join(fixture.root, '.nao', 'worktrees', 'project-id', 'user-1'));
		expect(file.content).toBe('repository content\n');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'context.md'), 'utf8')).toBe('worktree edit\n');
		expectLiveUnchanged(fixture.live, before);
	});

	it.each([
		['personal accounts', (provider: ContextRepositoryProvider) => provider, 'nao <naoagent@getnao.io>'],
		[
			'a shared access token',
			(provider: ContextRepositoryProvider) => withSharedAccessToken(provider, 'shared-token'),
			'Test User <test@example.com>',
		],
	])('credits the co-author of commits made through %s', async (_, withAccess, coAuthor) => {
		const fixture = createFixture();
		const context = { ...fixture.context, providerOverride: withAccess(localProvider(fixture.bare)) };
		const access = await fileAccess(context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'co-authored edit\n', file.hash, access);
		await createContextBranchAndCommit(context, { paths: ['/context.md'], message: 'Co-authored edit' });

		const repo = await ensureContextWorktree(context);
		const trailers = runGit(repo.worktreeRoot, ['log', '-1', '--format=%(trailers:key=Co-authored-by,valueonly)']);
		expect(trailers.toString().trim()).toBe(coAuthor);
	});

	it('encodes unsafe user ids without escaping the project worktree directory', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree({ ...fixture.context, userId: '../other/user' });
		const projectWorktrees = path.join(fixture.root, '.nao', 'worktrees', 'project-id');

		expect(path.dirname(repo.worktreeRoot)).toBe(projectWorktrees);
		expect(path.basename(repo.worktreeRoot)).toBe('%2E%2E%2Fother%2Fuser');
		expect(() => assertSafeDestructiveWorktreeTarget(repo.worktreeRoot, fixture.live)).not.toThrow();
	});

	it('uses git worktree add when the live folder is inside the connected clone', async () => {
		const fixture = createLocalCloneFixture();
		const before = snapshot(fixture.live);

		const repo = await ensureContextWorktree(fixture.context);
		const resolution = await resolveContextExplorerGit(fixture.context);

		expect(repo.projectPrefix).toBe('project');
		expect(resolution).toMatchObject({ status: 'available' });
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'project', 'context.md'), 'utf8')).toBe(
			'repository content\n',
		);
		expectLiveUnchanged(fixture.live, before);
	});

	it('uses a fresh full clone and configured subpath for deployment-managed Git', async () => {
		const fixture = createLocalCloneFixture();
		setContextSourceEnv({
			url: 'https://github.com/nao/context.git',
			branch: 'main',
			subpath: 'project',
			token: 'deployment-token',
		});
		fixture.context.token = 'deployment-token';
		fixture.context.configOverride = undefined;

		const repo = await ensureContextWorktree(fixture.context);
		const gitDirectory = gitOutput(repo.worktreeRoot, ['rev-parse', '--absolute-git-dir']);

		expect(repo.provider).toBe('generic');
		expect(repo.projectPrefix).toBe('project');
		expect(fs.realpathSync(gitDirectory)).toBe(fs.realpathSync(path.join(repo.worktreeRoot, '.git')));
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'project', 'context.md'), 'utf8')).toBe(
			'repository content\n',
		);
	});

	it.each([
		['token', { token: 'deployment-token' }, 'deployment-token'],
		['SSH key', { sshKey: 'private-key' }, ''],
	] as const)('makes deployment-managed Git available with a %s', async (_label, credentials, token) => {
		const fixture = createFixture();
		setContextSourceEnv({ url: 'https://github.com/nao/context.git', ...credentials });
		fixture.context.token = token;
		fixture.context.configOverride = undefined;

		await expect(resolveContextExplorerGit(fixture.context)).resolves.toMatchObject({
			status: 'available',
			repo: { provider: 'generic', repoFullName: 'https://github.com/nao/context.git' },
		});
	});

	it('isolates users in detached worktrees from the same local clone', async () => {
		const fixture = createLocalCloneFixture();
		const secondContext = { ...fixture.context, userId: 'user-2' };

		const firstRepo = await ensureContextWorktree(fixture.context);
		const secondRepo = await ensureContextWorktree(secondContext);
		const firstAccess = await fileAccess(fixture.context);
		const secondAccess = await fileAccess(secondContext);
		const firstFile = await readFileContent('/context.md', firstAccess);
		await writeFileContent('/context.md', 'first user edit\n', firstFile.hash, firstAccess);

		expect(firstRepo.worktreeRoot).not.toBe(secondRepo.worktreeRoot);
		expect(currentBranch(firstRepo.worktreeRoot)).toBe('HEAD');
		expect(currentBranch(secondRepo.worktreeRoot)).toBe('HEAD');
		expect((await getContextRepositoryStatus(fixture.context)).branches?.currentBranch).toBe('main');
		expect((await getContextRepositoryStatus(secondContext)).branches?.currentBranch).toBe('main');
		expect((await readFileContent('/context.md', secondAccess)).content).toBe('repository content\n');
	});

	it('saves edits of a cloned project to a nao draft when no repository setting exists', async () => {
		const fixture = createLocalCloneFixture();
		fixture.context.configOverride = undefined;
		const worktree = getContextWorktreePath('project-id', fixture.live, 'user-1');
		const before = snapshot(fixture.live);

		const access = await fileAccess(fixture.context);
		const status = await getContextRepositoryStatus(fixture.context);
		const tree = await getFileTree(fixture.live);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'changed\n', file.hash, access);

		expect(access.git).toMatchObject({ status: 'unavailable', reason: 'no-repo', repo: null });
		expect(status).toMatchObject({ repo: null, gitUnavailableReason: 'no-repo', isGitRepository: false });
		expect(tree.map((entry) => entry.name)).toContain('context.md');
		expect(file).toMatchObject({ content: 'repository content\n', isEditable: true, reason: null });
		expect(contextDraftMocks.saveDraftFile).toHaveBeenCalledWith(
			{ projectId: 'project-id', userId: 'user-1' },
			{ path: 'context.md', content: 'changed\n', baseHash: file.hash },
			null,
		);
		expectLiveUnchanged(fixture.live, before);
		expect(fs.existsSync(worktree)).toBe(false);
	});

	it('uses an explicit override before the saved repository setting', async () => {
		contextConfigMocks.getConfig.mockResolvedValue({
			repoFullName: 'nao/saved',
			repoProvider: 'github',
		});

		await expect(
			resolveContextRepository('project-id', { provider: 'gitlab', repoFullName: 'nao/override' }),
		).resolves.toMatchObject({
			provider: 'gitlab',
			repoFullName: 'nao/override',
			source: 'settings',
		});
		await expect(resolveContextRepository('project-id', null)).resolves.toBeNull();
		expect(contextConfigMocks.getConfig).not.toHaveBeenCalled();
	});

	it('uses the saved repository setting when no override is provided', async () => {
		contextConfigMocks.getConfig.mockResolvedValue({
			repoFullName: 'nao/saved',
			repoProvider: 'gitlab',
		});

		await expect(resolveContextRepository('project-id')).resolves.toMatchObject({
			provider: 'gitlab',
			repoFullName: 'nao/saved',
			source: 'settings',
			webUrl: 'https://gitlab.com/nao/saved',
		});
	});

	it('rejects a repository connection when the live project clone points elsewhere', async () => {
		const fixture = createLocalCloneFixture();
		const selected = createFixture({
			'nao_config.yaml': 'name: selected\n',
			'context.md': 'selected repository content\n',
		});
		const updateConfig = vi.fn().mockResolvedValue(undefined);
		const worktree = getContextWorktreePath('project-id', fixture.live, 'user-1');

		await expect(
			connectContextRepository(
				{
					...fixture.context,
					provider: 'github',
					repoFullName: 'nao/selected',
				},
				{
					provider: localProvider(selected.bare, 'https://github.com/nao/selected.git'),
					updateConfig,
				},
			),
		).rejects.toThrow("The selected repository does not match the live project's Git repository.");
		expect(updateConfig).not.toHaveBeenCalled();
		expect(fs.existsSync(worktree)).toBe(false);
	});

	it('keeps a persisted repository mismatch unavailable and blocks Git mutations', async () => {
		const fixture = createLocalCloneFixture();
		const selected = createFixture();
		const context = {
			...fixture.context,
			configOverride: { provider: 'github' as const, repoFullName: 'nao/selected' },
			providerOverride: localProvider(selected.bare, 'https://github.com/nao/selected.git'),
		};

		await expect(resolveContextExplorerGit(context)).resolves.toMatchObject({
			status: 'unavailable',
			reason: 'repository-mismatch',
			message: "The selected repository does not match the live project's Git repository.",
		});
		await expect(getContextRepositoryStatus(context)).resolves.toMatchObject({
			gitUnavailableReason: 'repository-mismatch',
			gitUnavailableMessage: "The selected repository does not match the live project's Git repository.",
			isGitRepository: false,
		});
		await expect(createContextBranch(context, 'nao/blocked')).rejects.toThrow(
			"The selected repository does not match the live project's Git repository.",
		);
	});

	it('refreshes a missing GitLab origin HEAD and detects a non-main default branch before saving', async () => {
		const fixture = createFixture();
		runGit(fixture.seed, ['branch', 'develop']);
		runGit(fixture.seed, ['push', fixture.bare, 'develop']);
		runGit(fixture.root, ['--git-dir', fixture.bare, 'symbolic-ref', 'HEAD', 'refs/heads/develop']);
		const context = {
			...fixture.context,
			configOverride: { provider: 'gitlab' as const, repoFullName: 'nao/context' },
			providerOverride: localProvider(fixture.bare, fixture.bare),
		};
		const repo = await ensureContextWorktree(context);
		runGit(repo.worktreeRoot, ['symbolic-ref', '--delete', 'refs/remotes/origin/HEAD']);
		const updateConfig = vi.fn().mockResolvedValue(undefined);

		const result = await connectContextRepository(
			{
				...context,
				provider: 'gitlab',
				repoFullName: 'nao/context',
			},
			{ provider: context.providerOverride, updateConfig },
		);

		expect(result).toMatchObject({ provider: 'gitlab', defaultBranch: 'develop', branch: 'develop' });
		expect(gitOutput(repo.worktreeRoot, ['symbolic-ref', '--short', 'refs/remotes/origin/HEAD'])).toBe(
			'origin/develop',
		);
		expect(updateConfig).toHaveBeenCalledWith('project-id', {
			repoFullName: 'nao/context',
			repoProvider: 'gitlab',
		});
	});

	it('does not save the connection when the default branch refresh fails', async () => {
		const fixture = createFixture();
		const context = {
			...fixture.context,
			configOverride: { provider: 'gitlab' as const, repoFullName: 'nao/context' },
			providerOverride: localProvider(fixture.bare, fixture.bare),
		};
		const repo = await ensureContextWorktree(context);
		const missingRemote = path.join(fixture.root, 'missing.git');
		runGit(repo.worktreeRoot, ['remote', 'set-url', 'origin', missingRemote]);
		const provider = localProvider(fixture.bare, missingRemote);
		const updateConfig = vi.fn().mockResolvedValue(undefined);

		await expect(
			connectContextRepository(
				{
					...context,
					provider: 'gitlab',
					repoFullName: 'nao/context',
				},
				{ provider, updateConfig },
			),
		).rejects.toThrow();
		expect(updateConfig).not.toHaveBeenCalled();
	});

	it('supports GitLab repositories below the setup boundary', async () => {
		const fixture = createFixture();
		fixture.context.configOverride = { provider: 'gitlab', repoFullName: 'nao/context' };
		fixture.context.providerOverride = localProvider(fixture.bare, 'https://gitlab.com/nao/context.git');

		const resolution = await resolveContextExplorerGit(fixture.context);

		expect(resolution).toMatchObject({
			status: 'available',
			repo: { provider: 'gitlab', repoFullName: 'nao/context' },
		});
	});

	it('names GitLab in no-token guidance', async () => {
		const fixture = createFixture();
		fixture.context.configOverride = { provider: 'gitlab', repoFullName: 'nao/context' };
		fixture.context.token = null;
		const access = await fileAccess(fixture.context);

		await expect(readFileContent('/context.md', access)).resolves.toMatchObject({
			reason: 'no-token',
			guidance: {
				message: 'Connect your GitLab account before using Git actions in the context explorer.',
				actionLabel: 'Connect GitLab account',
			},
		});
	});

	it('names GitLab when its integration is unavailable', async () => {
		const fixture = createFixture();
		fixture.context.configOverride = { provider: 'gitlab', repoFullName: 'nao/context' };
		fixture.context.integrationAvailableOverride = false;
		const access = await fileAccess(fixture.context);

		await expect(readFileContent('/context.md', access)).resolves.toMatchObject({
			reason: 'github-unavailable',
			guidance: {
				message: 'GitLab is not configured for this instance. Add the GitLab client credentials first.',
			},
		});
	});

	it('self-heals a missing worktree', async () => {
		const fixture = createFixture();
		const first = await ensureContextWorktree(fixture.context);
		fs.rmSync(first.worktreeRoot, { recursive: true, force: true });

		const second = await ensureContextWorktree(fixture.context);

		expect(fs.readFileSync(path.join(second.worktreeRoot, 'context.md'), 'utf8')).toBe('repository content\n');
	});

	it('repairs a missing linked worktree through the allowed management flow', async () => {
		const fixture = createLocalCloneFixture();
		const first = await ensureContextWorktree(fixture.context);
		fs.rmSync(first.worktreeRoot, { recursive: true, force: true });

		const second = await ensureContextWorktree(fixture.context);

		expect(fs.readFileSync(path.join(second.worktreeRoot, 'project', 'context.md'), 'utf8')).toBe(
			'repository content\n',
		);
	});

	it('removes a user worktree and prunes its Git registration', async () => {
		const fixture = createLocalCloneFixture();
		const repo = await ensureContextWorktree(fixture.context);
		const repositoryRoot = gitOutput(fixture.live, ['rev-parse', '--show-toplevel']);

		await cleanupContextWorktree(fixture.context.projectId, fixture.context.projectFolder, fixture.context.userId);

		expect(fs.existsSync(repo.worktreeRoot)).toBe(false);
		expect(runGit(repositoryRoot, ['worktree', 'list', '--porcelain']).toString()).not.toContain(repo.worktreeRoot);
	});

	it('falls back to deployment Git after disconnecting a cloned project', async () => {
		const fixture = createLocalCloneFixture();
		setContextSourceEnv({
			url: fixture.bare,
			subpath: 'project',
			sshKey: 'deployment-key',
			platform: 'gitlab',
		});
		fixture.context.configOverride = undefined;
		let connected = true;
		contextConfigMocks.getConfig.mockImplementation(async () =>
			connected ? { repoFullName: 'nao/context', repoProvider: 'github' } : null,
		);
		const repo = await ensureContextWorktree(fixture.context);
		const updateConfig = vi.fn().mockImplementation(async () => {
			connected = false;
		});

		await disconnectContextRepository(fixture.context, { updateConfig });
		expect(fs.existsSync(repo.worktreeRoot)).toBe(false);
		const status = await getContextRepositoryStatus(fixture.context);
		const access = await fileAccess(fixture.context);

		expect(updateConfig).toHaveBeenCalledWith('project-id', {
			repoFullName: null,
			repoProvider: null,
		});
		expect(status).toMatchObject({
			repo: { provider: 'generic', platform: 'gitlab', repoFullName: fixture.bare },
			gitUnavailableReason: null,
			isGitRepository: true,
		});
		expect(access.git).toMatchObject({ status: 'available', repo: { provider: 'generic' } });
	});

	it('creates a branch and commits selected dirty files while leaving others uncommitted', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'repository content\n',
			'other.md': 'other\n',
		});
		const before = snapshot(fixture.live);
		const access = await fileAccess(fixture.context);
		const contextFile = await readFileContent('/context.md', access);
		const otherFile = await readFileContent('/other.md', access);
		await writeFileContent('/context.md', 'selected\n', contextFile.hash, access);
		await writeFileContent('/other.md', 'unselected\n', otherFile.hash, access);

		const result = await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Update context',
		});
		const changed = await getChangedContextFiles(fixture.context);

		expect(result.branch).toMatch(/^nao\/context-edits-[a-z0-9]+$/);
		expect(result.baseUsed).toBe('origin/main');
		expect(result.usedFallbackBase).toBe(false);
		expect(branchOwnershipMocks.claimContextBranch).toHaveBeenCalledWith('project-id', result.branch, 'user-1');
		expect(changed).toEqual([{ path: '/other.md', kind: 'modified', additions: 1, deletions: 1 }]);
		expect(
			runGit(path.join(fixture.root, '.nao', 'worktrees', 'project-id', 'user-1'), [
				'show',
				'HEAD:context.md',
			]).toString(),
		).toBe('selected\n');
		expectLiveUnchanged(fixture.live, before);
	});

	it('shows the working copy in the file tree while keeping live-only files', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'repository content\n',
			'dropped.md': 'old table\n',
		});
		fs.writeFileSync(path.join(fixture.live, 'live-only.md'), 'not in the repository\n');
		const access = await fileAccess(fixture.context);
		const worktreeRoot = path.join(fixture.root, '.nao', 'worktrees', 'project-id', 'user-1');
		fs.mkdirSync(path.join(worktreeRoot, 'databases'));
		fs.writeFileSync(path.join(worktreeRoot, 'databases', 'new_table.md'), 'synced table\n');
		fs.rmSync(path.join(worktreeRoot, 'dropped.md'));

		const tree = await getFileTree(access);

		expect(tree.map((entry) => entry.path)).toEqual([
			'/databases',
			'/context.md',
			'/live-only.md',
			'/nao_config.yaml',
		]);
		expect(tree[0].children?.map((entry) => entry.path)).toEqual(['/databases/new_table.md']);
		expect((await readFileContent('/databases/new_table.md', access)).content).toBe('synced table\n');
		expect((await readFileContent('/live-only.md', access)).content).toBe('not in the repository\n');
		expect((await searchFileContents('table', access)).results.map((result) => result.path)).toEqual([
			'/databases/new_table.md',
		]);
		expect((await searchFileContents('repository', access)).results.map((result) => result.path).sort()).toEqual([
			'/context.md',
			'/live-only.md',
		]);
	});

	it('reads the same untracked worktree copy that content search uses', async () => {
		const fixture = createFixture();
		fs.writeFileSync(path.join(fixture.live, 'synced.md'), 'live-only text\n');
		const access = await fileAccess(fixture.context);
		const repo = await ensureContextWorktree(fixture.context);
		fs.writeFileSync(path.join(repo.worktreeRoot, 'synced.md'), 'working-copy text\n');

		expect((await searchFileContents('working-copy', access)).results.map((result) => result.path)).toEqual([
			'/synced.md',
		]);
		expect((await searchFileContents('live-only', access)).results).toEqual([]);
		expect((await readFileContent('/synced.md', access)).content).toBe('working-copy text\n');
	});

	it('finds live-only files even when tracked live files fill the search limit', async () => {
		const trackedFiles = Object.fromEntries(
			Array.from({ length: 300 }, (_, index) => [`databases/table_${index}.md`, 'shared term\n']),
		);
		const fixture = createFixture({ 'nao_config.yaml': 'name: test\n', ...trackedFiles });
		writeFiles(fixture.live, trackedFiles);
		fs.mkdirSync(path.join(fixture.live, 'zz'));
		fs.writeFileSync(path.join(fixture.live, 'zz', 'live-only.md'), 'shared term\n');
		const access = await fileAccess(fixture.context);
		const repo = await ensureContextWorktree(fixture.context);
		for (const filePath of Object.keys(trackedFiles)) {
			fs.writeFileSync(path.join(repo.worktreeRoot, filePath), 'edited on the branch\n');
		}

		const response = await searchFileContents('shared term', access);

		expect(response.results.map((result) => result.path)).toEqual(['/zz/live-only.md']);
		expect(response.truncated).toBe(false);
	});

	it('hides generated .meta changes behind visible changes and commits them alongside', async () => {
		const fixture = createFixture();
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'synced\n', file.hash, access);
		const worktreeRoot = path.join(fixture.root, '.nao', 'worktrees', 'project-id', 'user-1');
		fs.mkdirSync(path.join(worktreeRoot, '.meta', 'databases'), { recursive: true });
		fs.writeFileSync(path.join(worktreeRoot, '.meta', 'databases', 'columns.json'), '{"version":1}\n');

		expect((await getChangedContextFiles(fixture.context)).map((entry) => entry.path)).toEqual(['/context.md']);

		await createContextBranchAndCommit(fixture.context, { paths: ['/context.md'], message: 'Sync' });

		expect(runGit(worktreeRoot, ['show', 'HEAD:.meta/databases/columns.json']).toString()).toBe('{"version":1}\n');
		expect(await getChangedContextFiles(fixture.context)).toEqual([]);

		fs.writeFileSync(path.join(worktreeRoot, '.meta', 'databases', 'columns.json'), '{"version":2}\n');
		expect((await getChangedContextFiles(fixture.context)).map((entry) => entry.path)).toEqual([
			'/.meta/databases/columns.json',
		]);
	});

	it('rejects partial commits while generated .meta changes are pending', async () => {
		const fixture = createFixture();
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'synced\n', file.hash, access);
		const worktreeRoot = path.join(fixture.root, '.nao', 'worktrees', 'project-id', 'user-1');
		fs.writeFileSync(path.join(worktreeRoot, 'other.md'), 'also synced\n');
		fs.mkdirSync(path.join(worktreeRoot, '.meta', 'databases'), { recursive: true });
		fs.writeFileSync(path.join(worktreeRoot, '.meta', 'databases', 'columns.json'), '{"version":1}\n');

		await expect(
			createContextBranchAndCommit(fixture.context, { paths: ['/context.md'], message: 'Partial sync' }),
		).rejects.toThrow('Generated files and metadata must be committed together. Select all synced files.');

		await commitContextChanges(fixture.context, { paths: 'all', message: 'Sync' });

		expect(runGit(worktreeRoot, ['show', 'HEAD:.meta/databases/columns.json']).toString()).toBe('{"version":1}\n');
		expect(await getChangedContextFiles(fixture.context)).toEqual([]);
	});

	it('rejects individual discards while generated .meta changes are pending', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'original context\n',
			'other.md': 'original other\n',
			'.meta/databases/columns.json': '{"version":1}\n',
		});
		const repo = await ensureContextWorktree(fixture.context);
		fs.writeFileSync(path.join(repo.worktreeRoot, 'context.md'), 'updated context\n');
		fs.writeFileSync(path.join(repo.worktreeRoot, 'other.md'), 'updated other\n');
		fs.writeFileSync(path.join(repo.worktreeRoot, '.meta/databases/columns.json'), '{"version":2}\n');

		await expect(discardContextFileChange(fixture.context, '/context.md')).rejects.toThrow(
			'Generated files and metadata must be discarded together. Discard all changes instead.',
		);

		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'context.md'), 'utf8')).toBe('updated context\n');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'other.md'), 'utf8')).toBe('updated other\n');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, '.meta/databases/columns.json'), 'utf8')).toBe(
			'{"version":2}\n',
		);

		await discardAllContextChanges(fixture.context);

		expect(await getChangedContextFiles(fixture.context)).toEqual([]);
		expect(fs.readFileSync(path.join(repo.worktreeRoot, '.meta/databases/columns.json'), 'utf8')).toBe(
			'{"version":1}\n',
		);
	});

	it('commits every change of a large sync together with its metadata', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		fs.mkdirSync(path.join(repo.worktreeRoot, 'databases'));
		for (let index = 0; index < 501; index++) {
			fs.writeFileSync(path.join(repo.worktreeRoot, 'databases', `table_${index}.md`), `table ${index}\n`);
		}
		fs.mkdirSync(path.join(repo.worktreeRoot, '.meta', 'databases'), { recursive: true });
		fs.writeFileSync(path.join(repo.worktreeRoot, '.meta', 'databases', 'columns.json'), '{"version":1}\n');

		await createContextBranchAndCommit(fixture.context, { paths: 'all', message: 'Large sync' });

		expect(await getChangedContextFiles(fixture.context)).toEqual([]);
		expect(
			runGit(repo.worktreeRoot, ['ls-tree', '-r', '--name-only', 'HEAD', 'databases'])
				.toString()
				.trim()
				.split('\n'),
		).toHaveLength(501);
	});

	it('reads the patch of the selected changes only, cut to the given length', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'notes[1].md': 'repository content\n',
			'notes1.md': 'other\n',
		});
		const access = await fileAccess(fixture.context);
		const selectedFile = await readFileContent('/notes[1].md', access);
		const otherFile = await readFileContent('/notes1.md', access);
		await writeFileContent('/notes[1].md', 'selected\n', selectedFile.hash, access);
		await writeFileContent('/notes1.md', 'unselected\n', otherFile.hash, access);

		const patch = await readContextChangesPatch(fixture.context, ['/notes[1].md'], 10_000);

		expect(patch).toContain('-repository content\n+selected');
		expect(patch).not.toContain('unselected');
		expect(await readContextChangesPatch(fixture.context, ['/notes[1].md'], 12)).toHaveLength(12);
	});

	it('uses the logged-in nao user as the commit identity', async () => {
		const fixture = createFixture();
		fixture.context.user = { name: 'Nao Account', email: 'nao-account@example.com' };
		await editFile(fixture.context, '/context.md', 'identity edit\n');

		await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Use account identity',
		});
		const repo = await ensureContextWorktree(fixture.context);

		expect(gitOutput(repo.worktreeRoot, ['log', '-1', '--format=%an <%ae>|%cn <%ce>'])).toBe(
			'Nao Account <nao-account@example.com>|Nao Account <nao-account@example.com>',
		);
	});

	it('rejects commits until an owned branch is checked out', async () => {
		const fixture = createFixture();
		await editFile(fixture.context, '/context.md', 'default branch edit\n');
		const repo = await ensureContextWorktree(fixture.context);
		const head = headCommit(repo.worktreeRoot);

		await expect(
			commitContextChanges(fixture.context, {
				paths: ['/context.md'],
				message: 'Unreachable commit',
			}),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Create a branch before committing context changes.',
		});

		expect(headCommit(repo.worktreeRoot)).toBe(head);
		expect(await getChangedContextFiles(fixture.context)).toHaveLength(1);
	});

	it('reports commits that have not been pushed to the current branch', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);

		const defaultStatus = await getContextRepositoryStatus(fixture.context);
		expect(defaultStatus.branches).toMatchObject({
			aheadCommitCount: 0,
			unpushedCommitCount: 0,
		});

		await createContextBranch(fixture.context, 'nao/empty');
		const emptyBranchStatus = await getContextRepositoryStatus(fixture.context);
		expect(emptyBranchStatus.branches).toMatchObject({
			currentBranch: 'nao/empty',
			defaultBranch: 'main',
			aheadCommitCount: 0,
			unpushedCommitCount: 0,
		});

		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'committed branch edit\n', file.hash, access);
		await commitContextChanges(fixture.context, {
			paths: ['/context.md'],
			message: 'Commit branch edit',
		});

		const committedBranchStatus = await getContextRepositoryStatus(fixture.context);
		expect(committedBranchStatus.branches).toMatchObject({
			aheadCommitCount: 1,
			unpushedCommitCount: 1,
		});
		expect(committedBranchStatus.branches?.unpushedCommits.map((commit) => commit.subject)).toEqual([
			'Commit branch edit',
		]);

		await pushContextExplorerBranch(fixture.context);
		const pushedBranchStatus = await getContextRepositoryStatus(fixture.context);
		expect(pushedBranchStatus.branches).toMatchObject({
			aheadCommitCount: 1,
			unpushedCommitCount: 0,
		});

		const pushedFile = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'another branch edit\n', pushedFile.hash, access);
		await commitContextChanges(fixture.context, {
			paths: ['/context.md'],
			message: 'Commit another edit',
		});
		const newCommitStatus = await getContextRepositoryStatus(fixture.context);
		expect(newCommitStatus.branches?.unpushedCommitCount).toBe(1);
		expect(newCommitStatus.branches?.unpushedCommits.map((commit) => commit.subject)).toEqual([
			'Commit another edit',
		]);
		expectLiveUnchanged(fixture.live, before);
	});

	it('takes the last commit back into the changes while it is not pushed, and never once pushed', async () => {
		const fixture = createFixture();
		await createContextBranch(fixture.context, 'nao/undo');
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'first edit\n', file.hash, access);
		await commitContextChanges(fixture.context, { paths: ['/context.md'], message: 'First edit' });
		await pushContextExplorerBranch(fixture.context);

		await expect(undoLastContextCommit(fixture.context)).rejects.toThrow('not pushed yet');

		const pushedFile = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'second edit\n', pushedFile.hash, access);
		await commitContextChanges(fixture.context, { paths: ['/context.md'], message: 'Second edit' });
		await undoLastContextCommit(fixture.context);

		const status = await getContextRepositoryStatus(fixture.context);
		expect(status.branches?.unpushedCommits).toEqual([]);
		expect((await getChangedContextFiles(fixture.context)).map((changed) => changed.path)).toEqual(['/context.md']);
		expect((await readFileContent('/context.md', access)).content).toBe('second edit\n');
	});

	it('refuses to undo a commit pushed from another checkout', async () => {
		const fixture = createFixture();
		await createContextBranch(fixture.context, 'nao/undo-elsewhere');
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'edit\n', file.hash, access);
		await commitContextChanges(fixture.context, { paths: ['/context.md'], message: 'Edit' });
		const repo = await ensureContextWorktree(fixture.context);
		runGit(repo.worktreeRoot, ['push', '--quiet', fixture.bare, 'HEAD:refs/heads/nao/undo-elsewhere']);

		await expect(undoLastContextCommit(fixture.context)).rejects.toThrow('not pushed yet');
	});

	it('shows only the default branch and branches owned by the current user', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		runGit(repo.worktreeRoot, ['update-ref', 'refs/remotes/origin/owned', 'HEAD']);
		runGit(repo.worktreeRoot, ['update-ref', 'refs/remotes/origin/colleague', 'HEAD']);
		runGit(repo.worktreeRoot, ['symbolic-ref', 'refs/remotes/origin/HEAD', 'refs/remotes/origin/main']);
		branchOwnershipMocks.owners.set('project-id:owned', 'user-1');
		branchOwnershipMocks.owners.set('project-id:colleague', 'user-2');

		const status = await getContextRepositoryStatus(fixture.context);

		expect(status.branches?.branches).toEqual(['main', 'owned']);
		expect(status.branches?.branches).not.toContain('origin');
	});

	it('opens a branch of another user read-only at its pushed head', async () => {
		const fixture = createFixture();
		await ensureContextWorktree(fixture.context);
		const colleagueHead = pushBranch(fixture, 'colleague', 'colleague@example.com', {
			'context.md': 'colleague\n',
		});
		branchOwnershipMocks.owners.set('project-id:colleague', 'user-2');

		const branches = await switchContextBranch(fixture.context, 'colleague');
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);

		expect(branches).toMatchObject({ currentBranch: 'colleague', isCurrentBranchOwned: false });
		expect(file).toMatchObject({ content: 'colleague\n', isEditable: false, reason: 'branch-of-others' });
		await expect(writeFileContent('/context.md', 'edit\n', file.hash, access)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(pushContextExplorerBranch(fixture.context)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(runGit(fixture.seed, ['rev-parse', 'colleague']).toString().trim()).toBe(colleagueHead);
	});

	it('pulls the latest pushed commit of a branch of another user', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		pushBranch(fixture, 'colleague', 'colleague@example.com', { 'context.md': 'colleague\n' });
		branchOwnershipMocks.owners.set('project-id:colleague', 'user-2');
		await switchContextBranch(fixture.context, 'colleague');
		const newHead = pushCommitOnBranch(fixture, 'colleague', { 'context.md': 'colleague again\n' });

		await pullContextBranch(fixture.context);

		expect(runGit(repo.worktreeRoot, ['rev-parse', 'HEAD']).toString().trim()).toBe(newHead);
	});

	it('fast-forwards an own branch to its pushed head, unless it holds unpushed commits', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		await createContextBranch(fixture.context, 'nao/shared');
		await commitContextFile(fixture, 'first\n');
		await pushContextExplorerBranch(fixture.context);
		const pushedHead = pushCommitOnBranch(fixture, 'nao/shared', { 'context.md': 'pushed elsewhere\n' });

		await pullContextBranch(fixture.context);
		expect(runGit(repo.worktreeRoot, ['rev-parse', 'HEAD']).toString().trim()).toBe(pushedHead);

		pushCommitOnBranch(fixture, 'nao/shared', { 'context.md': 'pushed again\n' });
		await commitContextFile(fixture, 'local\n');
		await expect(pullContextBranch(fixture.context)).rejects.toMatchObject({ code: 'CONFLICT' });
	});

	it('lists every remote branch with its last author, marking the branches of the user', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		pushBranch(fixture, 'colleague', 'colleague@example.com', { 'context.md': 'colleague\n' });
		pushBranch(fixture, 'by-email', 'TEST@example.com', { 'context.md': 'mine\n' });
		runGit(repo.worktreeRoot, ['branch', 'nao/unpushed']);
		branchOwnershipMocks.owners.set('project-id:nao/unpushed', 'user-1');

		const { branches, canFilterMine } = await listContextRepositoryBranches(fixture.context);
		const mineByName = Object.fromEntries(branches.map((branch) => [branch.name, branch.isMine]));

		expect(canFilterMine).toBe(true);
		expect(mineByName).toEqual({ main: true, colleague: false, 'by-email': true, 'nao/unpushed': true });
		expect(branches.find((branch) => branch.name === 'colleague')?.author).toEqual({ name: 'Test', login: null });
	});

	it('returns an unavailable status when git is unavailable or no repository is connected', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);
		await ensureContextWorktree(fixture.context);
		const originalPath = process.env.PATH;

		try {
			process.env.PATH = '';
			await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
				gitUnavailableReason: 'git-unavailable',
				branches: null,
			});
			await expect(getChangedContextFiles(fixture.context)).resolves.toEqual([]);
		} finally {
			process.env.PATH = originalPath;
		}

		const disconnectedContext = { ...fixture.context, configOverride: null };
		await expect(getContextRepositoryStatus(disconnectedContext)).resolves.toMatchObject({
			gitUnavailableReason: 'no-repo',
			branches: null,
		});
		await expect(getChangedContextFiles(disconnectedContext)).resolves.toEqual([]);
		expectLiveUnchanged(fixture.live, before);
	});

	it('reads source content as read-only when Git resolution throws', async () => {
		const fixture = createFixture();
		await ensureContextWorktree(fixture.context);
		const originalPath = process.env.PATH;

		try {
			process.env.PATH = '';
			const git = await resolveContextExplorerGitSafely(fixture.context);
			const file = await readFileContent('/context.md', {
				projectFolder: fixture.live,
				git,
				draftOwner: { projectId: fixture.context.projectId, userId: fixture.context.userId },
			});

			expect(git).toMatchObject({
				status: 'unavailable',
				reason: 'git-unavailable',
				message: 'Repository status is temporarily unavailable.',
			});
			expect(loggerMocks.warn).toHaveBeenCalledWith(
				'Failed to resolve context explorer git for user user-1 in project project-id',
				{
					source: 'system',
					context: { error: expect.objectContaining({ message: expect.any(String) }) },
				},
			);
			expect(file).toMatchObject({
				content: 'live content\n',
				isEditable: false,
				reason: 'git-unavailable',
			});
		} finally {
			process.env.PATH = originalPath;
		}
	});

	it('redacts credentialed URLs from Git resolution errors', async () => {
		const fixture = createFixture();
		const provider = fixtureProvider(fixture);
		vi.spyOn(provider, 'authenticatedRepoUrl').mockImplementation(() => {
			throw new Error('Clone failed for https://oauth2:SECRET@example.com/repo.git');
		});

		await expect(resolveContextExplorerGitSafely(fixture.context)).resolves.toMatchObject({
			status: 'unavailable',
			reason: 'git-unavailable',
		});
		expect(loggerMocks.warn).toHaveBeenCalledWith(
			'Failed to resolve context explorer git for user user-1 in project project-id',
			{
				source: 'system',
				context: {
					error: expect.objectContaining({
						message: 'Clone failed for https://***@example.com/repo.git',
					}),
				},
			},
		);
		expect(JSON.stringify(loggerMocks.warn.mock.calls.at(-1)?.[1])).not.toContain('SECRET');
	});

	it('reports line changes for tracked, untracked, and binary files without changing the live folder', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'repository content\n',
			'binary.dat': 'plain text\n',
		});
		const before = snapshot(fixture.live);
		const repo = await ensureContextWorktree(fixture.context);
		fs.writeFileSync(path.join(repo.worktreeRoot, 'context.md'), 'replacement\nextra\n');
		fs.writeFileSync(path.join(repo.worktreeRoot, 'new.md'), 'first\nsecond\n');
		fs.writeFileSync(path.join(repo.worktreeRoot, 'binary.dat'), Buffer.from([0, 1, 2, 3]));

		await expect(getChangedContextFiles(fixture.context)).resolves.toEqual([
			{ path: '/binary.dat', kind: 'modified', additions: null, deletions: null },
			{ path: '/context.md', kind: 'modified', additions: 2, deletions: 1 },
			{ path: '/new.md', kind: 'untracked', additions: 2, deletions: 0 },
		]);
		expectLiveUnchanged(fixture.live, before);
	});

	it('does not count lines in oversized untracked files', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		const oversizedFile = path.join(repo.worktreeRoot, 'oversized.md');
		fs.writeFileSync(oversizedFile, '');
		fs.truncateSync(oversizedFile, MAX_CONTEXT_FILE_SIZE + 1);

		await expect(getChangedContextFiles(fixture.context)).resolves.toEqual([
			{ path: '/oversized.md', kind: 'untracked', additions: null, deletions: null },
		]);
	});

	it('returns the restored hash when discarding a tracked binary file', async () => {
		const restoredContent = Buffer.from([0, 1, 2, 3]);
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'binary.dat': restoredContent.toString(),
		});
		const repo = await ensureContextWorktree(fixture.context);
		fs.writeFileSync(path.join(repo.worktreeRoot, 'binary.dat'), Buffer.from([5, 6, 7]));

		const result = await discardContextFileChange(fixture.context, '/binary.dat');

		expect(result.hash).not.toBeNull();
		expect(result.hash).toBe(createHash('sha256').update(restoredContent).digest('hex'));
	});

	it('returns the restored hash when discarding a tracked oversized file', async () => {
		const restoredContent = 'x'.repeat(MAX_CONTEXT_FILE_SIZE + 1);
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'oversized.md': restoredContent,
		});
		const repo = await ensureContextWorktree(fixture.context);
		fs.writeFileSync(path.join(repo.worktreeRoot, 'oversized.md'), 'changed\n');

		const result = await discardContextFileChange(fixture.context, '/oversized.md');

		expect(result.hash).not.toBeNull();
		expect(result.hash).toBe(createHash('sha256').update(restoredContent).digest('hex'));
	});

	it('does not read an untracked symlink and discards only the link', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		const externalFile = path.join(fixture.root, 'external-secret.md');
		const symlinkPath = path.join(repo.worktreeRoot, 'external-link.md');
		fs.writeFileSync(externalFile, 'external secret\n');
		fs.symlinkSync(externalFile, symlinkPath);

		await expect(getContextFileDiff(fixture.context, '/external-link.md')).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(discardContextFileChange(fixture.context, '/external-link.md')).resolves.toEqual({
			hash: null,
		});

		expect(fs.existsSync(symlinkPath)).toBe(false);
		expect(fs.readFileSync(externalFile, 'utf8')).toBe('external secret\n');
	});

	it('rejects discard through a symlinked parent before touching the external file', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'nested/context.md': 'repository content\n',
		});
		const repo = await ensureContextWorktree(fixture.context);
		const nestedPath = path.join(repo.worktreeRoot, 'nested');
		const externalDirectory = path.join(fixture.root, 'external');
		const externalFile = path.join(externalDirectory, 'context.md');
		fs.rmSync(nestedPath, { recursive: true });
		fs.mkdirSync(externalDirectory);
		fs.writeFileSync(externalFile, 'external file\n');
		fs.symlinkSync(externalDirectory, nestedPath, 'dir');

		await expect(discardContextFileChange(fixture.context, '/nested/context.md')).rejects.toThrow('symlink');

		expect(fs.readFileSync(externalFile, 'utf8')).toBe('external file\n');
		expect(fs.lstatSync(nestedPath).isSymbolicLink()).toBe(true);
	});

	it('refuses to discard ignored files that are not listed as changes', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'.gitignore': '.meta/\nignored.md\n',
		});
		const repo = await ensureContextWorktree(fixture.context);
		const metadataPath = path.join(repo.worktreeRoot, '.meta', 'databases', 'columns.json');
		fs.mkdirSync(path.dirname(metadataPath), { recursive: true });
		fs.writeFileSync(metadataPath, '{}\n');
		fs.writeFileSync(path.join(repo.worktreeRoot, 'ignored.md'), 'local only\n');

		for (const filePath of ['/.meta/databases/columns.json', '/ignored.md']) {
			await expect(discardContextFileChange(fixture.context, filePath)).rejects.toThrow(
				'This file has no changes.',
			);
		}
		expect(fs.existsSync(metadataPath)).toBe(true);
		expect(fs.existsSync(path.join(repo.worktreeRoot, 'ignored.md'))).toBe(true);
	});

	it('reads modified, added, and deleted files across a historical commit range', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'old context\n',
			'deleted.md': 'remove me\n',
		});
		const repo = await ensureContextWorktree(fixture.context);
		const fromCommit = headCommit(repo.worktreeRoot);
		fs.writeFileSync(path.join(fixture.seed, 'context.md'), 'new context\nsecond line\n');
		fs.writeFileSync(path.join(fixture.seed, 'added.md'), 'new file\n');
		fs.rmSync(path.join(fixture.seed, 'deleted.md'));
		commitAll(fixture.seed, 'historical changes');
		runGit(fixture.seed, ['push', fixture.bare, 'main']);
		const toCommit = headCommit(fixture.seed);
		runGit(repo.worktreeRoot, ['fetch', fixture.bare, 'main']);
		const range = { fromCommit, toCommit };

		await expect(getContextFileDiff(fixture.context, '/context.md', range)).resolves.toEqual({
			path: '/context.md',
			kind: 'modified',
			additions: 2,
			deletions: 1,
			oldContent: 'old context\n',
			newContent: 'new context\nsecond line\n',
		});
		await expect(getContextFileDiff(fixture.context, '/added.md', range)).resolves.toEqual({
			path: '/added.md',
			kind: 'untracked',
			additions: 1,
			deletions: 0,
			oldContent: '',
			newContent: 'new file\n',
		});
		await expect(getContextFileDiff(fixture.context, '/deleted.md', range)).resolves.toEqual({
			path: '/deleted.md',
			kind: 'deleted',
			additions: 0,
			deletions: 1,
			oldContent: 'remove me\n',
			newContent: '',
		});
	});

	it('makes a pulled feature-branch target available for an immediate local switch', async () => {
		const fixture = createFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const repo = await ensureContextWorktree(fixture.context);
		const fromCommit = headCommit(repo.worktreeRoot);
		runGit(repo.worktreeRoot, ['branch', 'review']);
		branchOwnershipMocks.owners.set('project-id:review', 'user-1');
		await switchContextBranch(fixture.context, 'review');
		writeRemoteChange(fixture, 'context.md', 'latest live context\n');
		const toCommit = headCommit(fixture.seed);
		const authenticatedRepoUrl = vi.spyOn(provider, 'authenticatedRepoUrl');
		await pullLiveContext(fixture.context);

		expect(() => runGit(repo.worktreeRoot, ['cat-file', '-e', `${toCommit}^{commit}`])).not.toThrow();
		expect(currentBranch(repo.worktreeRoot)).toBe('review');
		expect(headCommit(repo.worktreeRoot)).toBe(fromCommit);
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(toCommit);
		await expect(getHistoricalContextDiffActions(fixture.context, [{ fromCommit, toCommit }])).resolves.toEqual([
			'switch',
		]);
		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			fileExplorerUpdate: { updateNeeded: false, switchNeeded: true, branch: 'main' },
		});
		expect(authenticatedRepoUrl).toHaveBeenCalledOnce();

		await expect(updateContextWorktree(fixture.context, [fromCommit, toCommit])).resolves.toEqual({
			branch: 'main',
			commit: toCommit,
			fetched: false,
		});
		expect(authenticatedRepoUrl).toHaveBeenCalledOnce();
		await expect(
			getContextFileDiff(fixture.context, '/context.md', { fromCommit, toCommit }),
		).resolves.toMatchObject({
			path: '/context.md',
			oldContent: 'repository content\n',
			newContent: 'latest live context\n',
		});

		expect(currentBranch(repo.worktreeRoot)).toBe('HEAD');
		expect(headCommit(repo.worktreeRoot)).toBe(toCommit);
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'review'])).toBe(fromCommit);
		await expect(getHistoricalContextDiffActions(fixture.context, [{ fromCommit, toCommit }])).resolves.toEqual([
			'open',
		]);
		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			fileExplorerUpdate: { updateNeeded: false, switchNeeded: false, branch: 'main' },
		});
	});

	it('switches locally from a feature branch when the live target is current', async () => {
		const fixture = createFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const repo = await ensureContextWorktree(fixture.context);
		const commit = headCommit(repo.worktreeRoot);
		runGit(repo.worktreeRoot, ['branch', 'review']);
		branchOwnershipMocks.owners.set('project-id:review', 'user-1');
		await switchContextBranch(fixture.context, 'review');
		const authenticatedRepoUrl = vi.spyOn(provider, 'authenticatedRepoUrl');

		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			fileExplorerUpdate: { updateNeeded: false, switchNeeded: true, branch: 'main' },
		});
		await expect(
			getHistoricalContextDiffActions(fixture.context, [{ fromCommit: commit, toCommit: commit }]),
		).resolves.toEqual(['switch']);

		await expect(updateContextWorktree(fixture.context, [commit])).resolves.toEqual({
			branch: 'main',
			commit,
			fetched: false,
		});

		expect(authenticatedRepoUrl).not.toHaveBeenCalled();
		expect(currentBranch(repo.worktreeRoot)).toBe('HEAD');
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'review'])).toBe(commit);
		await expect(
			getHistoricalContextDiffActions(fixture.context, [{ fromCommit: commit, toCommit: commit }]),
		).resolves.toEqual(['open']);
	});

	it('keeps a dirty feature branch unchanged when preparing a historical diff', async () => {
		const fixture = createFixture();
		const provider = localProvider(fixture.bare, fixture.bare);
		fixture.context.providerOverride = provider;
		const repo = await ensureContextWorktree(fixture.context);
		const commit = headCommit(repo.worktreeRoot);
		runGit(repo.worktreeRoot, ['branch', 'review']);
		branchOwnershipMocks.owners.set('project-id:review', 'user-1');
		await switchContextBranch(fixture.context, 'review');
		fs.writeFileSync(path.join(repo.worktreeRoot, 'context.md'), 'uncommitted feature edit\n');
		writeRemoteChange(fixture, 'context.md', 'remote context edit\n');
		const authenticatedRepoUrl = vi.spyOn(provider, 'authenticatedRepoUrl');

		await expect(
			getHistoricalContextDiffActions(fixture.context, [{ fromCommit: commit, toCommit: commit }]),
		).resolves.toEqual(['blocked']);

		await expect(updateContextWorktree(fixture.context, [commit])).rejects.toMatchObject({
			code: 'CONFLICT',
			message: 'Commit or discard changes before switching branches.',
		});

		expect(authenticatedRepoUrl).not.toHaveBeenCalled();
		expect(currentBranch(repo.worktreeRoot)).toBe('review');
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'origin/main'])).toBe(commit);
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'context.md'), 'utf8')).toBe('uncommitted feature edit\n');
	});

	it('updates to the configured deployment branch', async () => {
		const fixture = createFixture();
		runGit(fixture.seed, ['switch', '-c', 'release']);
		fs.writeFileSync(path.join(fixture.seed, 'context.md'), 'released context\n');
		commitAll(fixture.seed, 'release context');
		runGit(fixture.seed, ['push', fixture.bare, 'release']);
		setContextSourceEnv({ url: fixture.bare, branch: 'release', token: 'deployment-token' });
		fixture.context = {
			...baseContext(fixture.live),
			configOverride: undefined,
			token: '',
			providerOverride: localProvider(fixture.bare, fixture.bare),
		};
		const repo = await ensureContextWorktree(fixture.context);
		const fromCommit = headCommit(repo.worktreeRoot);
		runGit(repo.worktreeRoot, ['branch', 'review']);
		branchOwnershipMocks.owners.set('project-id:review', 'user-1');
		await switchContextBranch(fixture.context, 'review');
		fs.writeFileSync(path.join(fixture.seed, 'context.md'), 'latest released context\n');
		commitAll(fixture.seed, 'update release context');
		runGit(fixture.seed, ['push', fixture.bare, 'release']);
		const toCommit = headCommit(fixture.seed);

		await expect(updateContextWorktree(fixture.context, [fromCommit, toCommit])).resolves.toEqual({
			branch: 'release',
			commit: toCommit,
			fetched: true,
		});
		await expect(
			getContextFileDiff(fixture.context, '/context.md', { fromCommit, toCommit }),
		).resolves.toMatchObject({
			oldContent: 'released context\n',
			newContent: 'latest released context\n',
		});

		expect(headCommit(repo.worktreeRoot)).toBe(toCommit);
		expect(gitOutput(repo.worktreeRoot, ['rev-parse', 'review'])).toBe(fromCommit);
	});

	it('rejects invalid historical commits, unchanged files, and paths outside the context project', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		const commit = headCommit(repo.worktreeRoot);

		await expect(
			getContextFileDiff(fixture.context, '/context.md', {
				fromCommit: 'abc1234',
				toCommit: commit,
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			getContextFileDiff(fixture.context, '/context.md', {
				fromCommit: commit,
				toCommit: commit,
			}),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		await expect(
			getContextFileDiff(fixture.context, '/../outside.md', {
				fromCommit: commit,
				toCommit: commit,
			}),
		).rejects.toThrow('outside the project folder');
	});

	it('falls back to the current HEAD when the fetched default cannot accept dirty edits', async () => {
		const fixture = createFixture();
		await editFile(fixture.context, '/context.md', 'local edit\n');
		const repo = await ensureContextWorktree(fixture.context);
		writeRemoteChange(fixture, 'context.md', 'remote edit\n');

		const result = await createContextBranchAndCommit(fixture.context, {
			branch: 'nao/fallback',
			paths: ['/context.md'],
			message: 'Keep local edit',
		});

		expect(result.usedFallbackBase).toBe(true);
		expect(result.baseUsed).toMatch(/^[a-f0-9]{40}$/);
		expect(runGit(repo.worktreeRoot, ['show', 'HEAD:context.md']).toString()).toBe('local edit\n');
	});

	it('creates a branch from the current HEAD when the fetched default cannot accept dirty edits', async () => {
		const fixture = createFixture();
		await editFile(fixture.context, '/context.md', 'local edit\n');
		const repo = await ensureContextWorktree(fixture.context);
		writeRemoteChange(fixture, 'context.md', 'remote edit\n');

		const result = await createContextBranch(fixture.context, 'nao/fallback-without-commit');

		expect(result.usedFallbackBase).toBe(true);
		expect(result.currentBranch).toBe('nao/fallback-without-commit');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'context.md'), 'utf8')).toBe('local edit\n');
		expect(await getChangedContextFiles(fixture.context)).toEqual([
			{ path: '/context.md', kind: 'modified', additions: 1, deletions: 1 },
		]);
	});

	it('releases branch ownership when branch creation fails', async () => {
		const fixture = createFixture();
		const repo = await ensureContextWorktree(fixture.context);
		const indexLockPath = path.resolve(
			repo.worktreeRoot,
			gitOutput(repo.worktreeRoot, ['rev-parse', '--git-path', 'index.lock']),
		);
		fs.writeFileSync(indexLockPath, 'locked');

		await expect(createContextBranch(fixture.context, 'nao/failed')).rejects.toThrow();

		expect(branchOwnershipMocks.releaseContextBranch).toHaveBeenCalledWith('project-id', 'nao/failed', 'user-1');
		expect(branchOwnershipMocks.owners.has('project-id:nao/failed')).toBe(false);
	});

	it('commits selected files, then pushes and opens a pull request', async () => {
		const fixture = createFixture();
		await editFile(fixture.context, '/context.md', 'pull request edit\n');

		const commit = await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Update shared context',
		});
		const result = await pushContextExplorerBranch(fixture.context);

		expect(result).toEqual({
			branch: commit.branch,
			reviewRequest: { kind: 'created', url: 'https://github.com/nao/context/pull/1' },
		});
		expect(
			runGit(fixture.root, ['--git-dir', fixture.bare, 'show', `${result.branch}:context.md`]).toString(),
		).toBe('pull request edit\n');
	});

	it.each([
		{
			name: 'branch name collision',
			error: "Command failed: git push https://x-access-token:test-token@github.com/ad4mou/context-files-tes.git HEAD:refs/heads/adam To https://github.com/ad4mou/context-files-tes.git ! [remote rejected] HEAD -> adam (cannot lock ref 'refs/heads/adam': 'refs/heads/adam/context' exists; cannot create 'refs/heads/adam') error: failed to push some refs to 'https://github.com/ad4mou/context-files-tes.git'",
			expected:
				'The branch name "adam" can\'t be used because "adam/context" already exists; choose a different branch name.',
		},
		{
			name: 'remote branch changed',
			error: 'error: failed to push some refs\nhint: Updates were rejected because the tip is non-fast-forward',
			expected:
				'The branch changed on the remote repository since nao last checked it, so refresh and try again.',
		},
		{
			name: 'protected branch',
			error: 'remote: error: GH006: Protected branch update failed\npre-receive hook declined',
			expected:
				'The remote repository refused this push because a branch protection rule blocks changes to this branch.',
		},
		{
			name: 'credential rejected',
			error: 'fatal: unable to access repository: The requested URL returned error: 403',
			expected:
				'The repository rejected the configured Git credential; check that the token or SSH key is valid and has access.',
		},
		{
			name: 'repository not found',
			error: 'remote: Repository not found.\nfatal: repository returned error: 404',
			expected: 'This repository does not exist or the configured Git credential cannot access it.',
		},
		{
			name: 'unrecognised failure',
			error: 'Unexpected git failure for test-token',
			expected: 'Unexpected git failure for [redacted]',
		},
	])('shows a safe message for $name', async ({ error, expected }) => {
		const fixture = createFixture();
		const provider = fixtureProvider(fixture);
		await editFile(fixture.context, '/context.md', 'failed push edit\n');
		await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Prepare failed push',
		});
		vi.spyOn(provider, 'pushBranch').mockImplementation(() => {
			throw new Error(error);
		});

		await expect(pushContextExplorerBranch(fixture.context)).rejects.toThrow(expected);
	});

	it('switches clean existing branches and discards one or all changed paths', async () => {
		const fixture = createFixture({
			'nao_config.yaml': 'name: test\n',
			'context.md': 'repository content\n',
			'other.md': 'other\n',
		});
		const before = snapshot(fixture.live);
		const repo = await ensureContextWorktree(fixture.context);
		runGit(repo.worktreeRoot, ['branch', 'review']);
		branchOwnershipMocks.owners.set('project-id:review', 'user-1');
		await switchContextBranch(fixture.context, 'review');
		const access = await fileAccess(fixture.context);
		const first = await readFileContent('/context.md', access);
		const second = await readFileContent('/other.md', access);
		await writeFileContent('/context.md', 'first edit\n', first.hash, access);
		await writeFileContent('/other.md', 'second edit\n', second.hash, access);

		await discardContextFileChange(fixture.context, '/context.md');
		expect(await getChangedContextFiles(fixture.context)).toEqual([
			{ path: '/other.md', kind: 'modified', additions: 1, deletions: 1 },
		]);
		await discardAllContextChanges(fixture.context);
		expect(await getChangedContextFiles(fixture.context)).toEqual([]);
		expectLiveUnchanged(fixture.live, before);
	});

	it('resolves a subdirectory project and never touches a same-named root file', async () => {
		const fixture = createFixture({
			'context.md': 'root context\n',
			'analytics/nao_config.yaml': 'name: analytics\n',
			'analytics/context.md': 'analytics repository\n',
		});
		await editFile(fixture.context, '/context.md', 'analytics edit\n');
		const repo = await ensureContextWorktree(fixture.context);

		expect(repo.projectPrefix).toBe('analytics');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'context.md'), 'utf8')).toBe('root context\n');
		expect(fs.readFileSync(path.join(repo.worktreeRoot, 'analytics', 'context.md'), 'utf8')).toBe(
			'analytics edit\n',
		);
	});

	it('opens a pull request from branch commit messages in oldest-first order', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);
		const provider = fixtureProvider(fixture);
		const openReviewRequest = vi.spyOn(provider, 'openReviewRequest');
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'separately committed\n', file.hash, access);
		const committed = await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Update shared context',
		});
		const committedFile = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'second committed edit\n', committedFile.hash, access);
		await commitContextChanges(fixture.context, {
			paths: ['/context.md'],
			message: 'Clarify context details',
		});

		const result = await pushContextExplorerBranch(fixture.context);

		expect(result.branch).toBe(committed.branch);
		expect(openReviewRequest).toHaveBeenCalledWith('test-token', 'nao/context', {
			title: 'Update shared context',
			body: '- Update shared context\n- Clarify context details',
			head: committed.branch,
			base: 'main',
			requester: { name: 'Test User', email: 'test@example.com' },
			pushOutput: '',
		});
		expect(
			runGit(fixture.root, ['--git-dir', fixture.bare, 'show', `${committed.branch}:context.md`]).toString(),
		).toBe('second committed edit\n');
		expectLiveUnchanged(fixture.live, before);
	});

	it('pushes commits to an existing pull request without opening another', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);
		const provider = fixtureProvider(fixture);
		const existingPullRequest = { kind: 'created' as const, url: 'https://github.com/nao/context/pull/7' };
		vi.spyOn(provider, 'findOpenReviewRequest').mockResolvedValue(existingPullRequest);
		const openReviewRequest = vi.spyOn(provider, 'openReviewRequest');
		await editFile(fixture.context, '/context.md', 'existing pull request edit\n');
		const committed = await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'Update existing proposal',
		});

		const result = await pushContextExplorerBranch(fixture.context);

		expect(result).toEqual({
			branch: committed.branch,
			reviewRequest: { kind: 'created', url: existingPullRequest.url },
		});
		expect(openReviewRequest).not.toHaveBeenCalled();
		expect(
			runGit(fixture.root, ['--git-dir', fixture.bare, 'show', `${committed.branch}:context.md`]).toString(),
		).toBe('existing pull request edit\n');
		expectLiveUnchanged(fixture.live, before);
	});

	it('reuses the stored review link after later pushes stop printing it', async () => {
		const fixture = createFixture();
		const provider = fixtureProvider(fixture);
		const reviewLink = {
			kind: 'link' as const,
			url: 'https://git.example.com/nao/context/pullrequestcreate?source=nao/test',
		};
		vi.spyOn(provider, 'findOpenReviewRequest').mockImplementation(
			async ({ projectId, branch, userId }) =>
				branchOwnershipMocks.reviewRequests.get(`${projectId}:${branch}:${userId}`) ?? null,
		);
		const openReviewRequest = vi.spyOn(provider, 'openReviewRequest').mockResolvedValue(reviewLink);
		const access = await fileAccess(fixture.context);
		const file = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'first stored link edit\n', file.hash, access);
		const committed = await createContextBranchAndCommit(fixture.context, {
			paths: ['/context.md'],
			message: 'First stored link edit',
		});

		const firstPush = await pushContextExplorerBranch(fixture.context);
		const pushedFile = await readFileContent('/context.md', access);
		await writeFileContent('/context.md', 'second stored link edit\n', pushedFile.hash, access);
		await commitContextChanges(fixture.context, {
			paths: ['/context.md'],
			message: 'Second stored link edit',
		});
		const secondPush = await pushContextExplorerBranch(fixture.context);

		expect(firstPush).toEqual({ branch: committed.branch, reviewRequest: reviewLink });
		expect(secondPush).toEqual({ branch: committed.branch, reviewRequest: reviewLink });
		expect(openReviewRequest).toHaveBeenCalledOnce();
		expect(branchOwnershipMocks.setContextBranchReviewRequest).toHaveBeenCalledWith(
			'project-id',
			committed.branch,
			'user-1',
			reviewLink,
		);
	});

	it('reports an empty branch as having nothing to push without throwing', async () => {
		const fixture = createFixture();
		const before = snapshot(fixture.live);
		await createContextBranch(fixture.context, 'nao/empty-proposal');

		await expect(getContextRepositoryStatus(fixture.context)).resolves.toMatchObject({
			branches: {
				currentBranch: 'nao/empty-proposal',
				aheadCommitCount: 0,
				unpushedCommitCount: 0,
			},
			openReviewRequest: null,
		});
		expectLiveUnchanged(fixture.live, before);
	});

	it('degrades missing and ambiguous projects to read-only live browsing', async () => {
		for (const files of [
			{ 'context.md': 'repository\n' },
			{ 'one/nao_config.yaml': 'one\n', 'two/nao_config.yaml': 'two\n' },
		]) {
			const fixture = createFixture(files);
			const before = snapshot(fixture.live);
			const access = await fileAccess(fixture.context);
			const tree = await getFileTree(fixture.live);
			const file = await readFileContent('/context.md', access);

			expect(access.git.status).toBe('unavailable');
			expect(tree.some((entry) => entry.name === 'context.md')).toBe(true);
			expect(file.isEditable).toBe(false);
			expectLiveUnchanged(fixture.live, before);
		}
	});

	it('keeps browsing available without a token while refusing mutation', async () => {
		const root = temporaryRoot();
		const live = path.join(root, 'live');
		fs.mkdirSync(live);
		fs.writeFileSync(path.join(live, 'context.md'), 'live\n');
		const context: ContextExplorerGitContext = { ...baseContext(live), token: null };

		const access = await fileAccess(context);
		const file = await readFileContent('/context.md', access);
		expect(file.content).toBe('live\n');
		expect(file.isEditable).toBe(false);
		await expect(writeFileContent('/context.md', 'blocked\n', file.hash, access)).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		await expect(discardAllContextChanges(context)).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(contextDraftMocks.saveDraftFile).not.toHaveBeenCalled();
	});

	it('rejects every unsafe destructive target, including a repository containing the live folder', () => {
		const root = temporaryRoot();
		const live = path.join(root, 'repo', 'project');
		fs.mkdirSync(live, { recursive: true });

		expect(() => assertSafeDestructiveWorktreeTarget(path.join(root, 'repo'), live)).toThrow(
			'outside a .nao/worktrees',
		);
		expect(() => assertSafeDestructiveWorktreeTarget(live, live)).toThrow();
		expect(() => assertSafeDestructiveWorktreeTarget(path.join(root, '.nao', 'worktrees'), live)).toThrow();
		expect(() => assertSafeDestructiveWorktreeTarget(path.join(root, '.nao', 'worktrees', 'safe'), live)).toThrow();
		expect(() =>
			assertSafeDestructiveWorktreeTarget(path.join(root, '.nao', 'worktrees', 'safe', 'user'), live),
		).not.toThrow();
	});

	it('allows only worktree management commands outside the asserted worktree', () => {
		const root = temporaryRoot();
		const live = path.join(root, 'live');
		const worktree = path.join(root, '.nao', 'worktrees', 'safe', 'user');

		expect(() => assertSafeDestructiveWorktreeCommand(worktree, root, ['restore', '--worktree', '.'])).toThrow(
			'outside the context worktree',
		);
		expect(() =>
			assertSafeDestructiveWorktreeCommand(worktree, root, ['worktree', 'add', '--detach', worktree, 'main']),
		).not.toThrow();
		expect(() =>
			assertSafeDestructiveWorktreeCommand(worktree, root, ['worktree', 'remove', '--force', worktree]),
		).not.toThrow();
		expect(() => assertSafeDestructiveWorktreeCommand(worktree, root, ['worktree', 'prune'])).not.toThrow();
		expect(fs.existsSync(live)).toBe(false);
	});

	it('refuses every destructive operation before touching a repository containing the live folder', async () => {
		const root = temporaryRoot();
		const repository = path.join(root, 'repository');
		const live = path.join(repository, 'project');
		fs.mkdirSync(live, { recursive: true });
		initRepository(repository);
		fs.writeFileSync(path.join(repository, 'preserve.md'), 'preserve\n');
		const before = snapshot(repository);
		const unsafe = { ...baseContext(live), projectId: '..' };
		const operations = [
			() => switchContextBranch(unsafe, 'main'),
			() => createContextBranch(unsafe, 'nao/test'),
			() => createContextBranchAndCommit(unsafe, { paths: ['/context.md'], message: 'test' }),
			() => commitContextChanges(unsafe, { paths: ['/context.md'], message: 'test' }),
			() => discardContextFileChange(unsafe, '/context.md'),
			() => discardAllContextChanges(unsafe),
			() => pushContextExplorerBranch(unsafe),
		];

		for (const operation of operations) {
			await expect(operation()).rejects.toThrow('Invalid project id');
		}
		await expect(ensureContextWorktree({ ...baseContext(live), userId: '' })).rejects.toThrow('Invalid user id');
		expect(snapshot(repository)).toEqual(before);
	});
});

function createFixture(files?: Record<string, string>): ContextGitFixture {
	return createContextGitFixture(temporaryRoot(), files);
}

function createLocalCloneFixture(): ContextGitFixture {
	const fixture = createFixture({
		'project/nao_config.yaml': 'name: test\n',
		'project/context.md': 'repository content\n',
	});
	const clone = path.join(fixture.root, 'clone');
	runGit(fixture.root, ['clone', fixture.bare, clone]);
	runGit(clone, ['remote', 'set-url', 'origin', 'https://github.com/nao/context.git']);
	fixture.live = path.join(clone, 'project');
	fixture.context = {
		...baseContext(fixture.live),
		providerOverride: localProvider(fixture.bare),
	};
	return fixture;
}

/** A local clone whose `origin` is the fixture's bare repository, as in a Git-deployed live project. */
function createBareOriginCloneFixture(): ContextGitFixture {
	const fixture = createLocalCloneFixture();
	runGit(fixture.live, ['remote', 'set-url', 'origin', fixture.bare]);
	return fixture;
}

/** Pushes a branch committed by the given author from the seed clone, returning its head. */
/** Adds a commit to a pushed branch from another checkout. */
function pushCommitOnBranch(fixture: ContextGitFixture, branch: string, files: Record<string, string>): string {
	runGit(fixture.seed, ['fetch', '--quiet', fixture.bare, `${branch}:${branch}`]);
	runGit(fixture.seed, ['switch', '--quiet', branch]);
	writeFiles(fixture.seed, files);
	runGit(fixture.seed, ['add', '-A']);
	runGit(fixture.seed, [
		'-c',
		'user.name=Test',
		'-c',
		'user.email=other@example.com',
		'commit',
		'--quiet',
		'-m',
		branch,
	]);
	runGit(fixture.seed, ['push', '--quiet', fixture.bare, branch]);
	runGit(fixture.seed, ['switch', '--quiet', 'main']);
	return runGit(fixture.seed, ['rev-parse', branch]).toString().trim();
}

async function commitContextFile(fixture: ContextGitFixture, content: string): Promise<void> {
	const access = await fileAccess(fixture.context);
	const file = await readFileContent('/context.md', access);
	await writeFileContent('/context.md', content, file.hash, access);
	await commitContextChanges(fixture.context, { paths: ['/context.md'], message: 'Edit context' });
}

function pushBranch(
	fixture: ContextGitFixture,
	branch: string,
	authorEmail: string,
	files: Record<string, string>,
): string {
	runGit(fixture.seed, ['switch', '--quiet', '-c', branch, 'main']);
	writeFiles(fixture.seed, files);
	runGit(fixture.seed, ['add', '-A']);
	runGit(fixture.seed, [
		'-c',
		'user.name=Test',
		'-c',
		`user.email=${authorEmail}`,
		'commit',
		'--quiet',
		'-m',
		branch,
	]);
	runGit(fixture.seed, ['push', '--quiet', fixture.bare, branch]);
	runGit(fixture.seed, ['switch', '--quiet', 'main']);
	return runGit(fixture.seed, ['rev-parse', branch]).toString().trim();
}

function temporaryRoot(): string {
	return createTemporaryFolder('nao-context-worktree-');
}

/** Restores the environment, the context source and the in-memory branch ownership after each test. */
function isolateContextGitState(): void {
	let originalEnv: typeof process.env;

	beforeEach(() => {
		originalEnv = { ...process.env };
		contextConfigMocks.getConfig.mockResolvedValue(null);
	});

	afterEach(() => {
		branchOwnershipMocks.owners.clear();
		branchOwnershipMocks.reviewRequests.clear();
		vi.clearAllMocks();
		process.env = originalEnv;
		__reloadEnvForTesting();
	});
}

function setContextSourceEnv({
	source = 'git',
	url = 'https://github.com/nao/context.git',
	branch,
	subpath,
	token,
	sshKey,
	platform,
}: {
	source?: string | null;
	url?: string;
	branch?: string;
	subpath?: string;
	token?: string;
	sshKey?: string;
	platform?: 'github' | 'gitlab' | 'bitbucket';
}): void {
	delete process.env.NAO_CONTEXT_SOURCE;
	delete process.env.NAO_CONTEXT_GIT_URL;
	delete process.env.NAO_CONTEXT_GIT_BRANCH;
	delete process.env.NAO_CONTEXT_GIT_SUBPATH;
	delete process.env.NAO_CONTEXT_GIT_TOKEN;
	delete process.env.NAO_CONTEXT_GIT_SSH_KEY;
	delete process.env.NAO_CONTEXT_GIT_PLATFORM;
	if (source) {
		process.env.NAO_CONTEXT_SOURCE = source;
	}
	if (url !== undefined) {
		process.env.NAO_CONTEXT_GIT_URL = url;
	}
	if (branch !== undefined) {
		process.env.NAO_CONTEXT_GIT_BRANCH = branch;
	}
	if (subpath !== undefined) {
		process.env.NAO_CONTEXT_GIT_SUBPATH = subpath;
	}
	if (token !== undefined) {
		process.env.NAO_CONTEXT_GIT_TOKEN = token;
	}
	if (sshKey !== undefined) {
		process.env.NAO_CONTEXT_GIT_SSH_KEY = sshKey;
	}
	if (platform !== undefined) {
		process.env.NAO_CONTEXT_GIT_PLATFORM = platform;
	}
	__reloadEnvForTesting();
}

function setProjectDeploymentEnv(fixture: ContextGitFixture): void {
	setContextSourceEnv({ url: fixture.bare, branch: 'main', subpath: 'project', sshKey: 'deployment-key' });
}

function installFakeGit(root: string, script: string): void {
	const bin = path.join(root, 'bin');
	fs.mkdirSync(bin);
	fs.writeFileSync(path.join(bin, 'git'), script, { mode: 0o700 });
	process.env.PATH = `${bin}:${process.env.PATH ?? ''}`;
}

function fixtureProvider(fixture: ContextGitFixture): ContextRepositoryProvider {
	const provider = fixture.context.providerOverride;
	if (!provider) {
		throw new Error('Expected a local provider.');
	}
	return provider;
}

async function editFile(context: ContextExplorerGitContext, filePath: string, content: string): Promise<void> {
	const access = await fileAccess(context);
	const file = await readFileContent(filePath, access);
	await writeFileContent(filePath, content, file.hash, access);
}

function writeRemoteChange(fixture: ContextGitFixture, filePath: string, content: string): void {
	fs.writeFileSync(path.join(fixture.seed, filePath), content);
	commitAll(fixture.seed, 'remote change');
	runGit(fixture.seed, ['push', fixture.bare, 'main']);
}

function headCommit(dir: string): string {
	return gitOutput(dir, ['rev-parse', 'HEAD']);
}

function currentBranch(dir: string): string {
	return gitOutput(dir, ['rev-parse', '--abbrev-ref', 'HEAD']);
}

function gitOutput(cwd: string, args: string[]): string {
	return runGit(cwd, args).toString().trim();
}

function peerNeedsClassicalKex(offered: string[]): boolean {
	return !offered.includes(HYBRID_KEX) && !offered.includes(NISTP384_KEX);
}

function smallestFailingKex(offered: string[]): string {
	const match = FAILING_CLASSICAL_KEX.find((algorithm) => offered.includes(algorithm));
	if (!match) {
		throw new Error('peer offered neither the hybrid, P-384, nor a classical fallback');
	}
	return match;
}

function localClientKexAlgorithms(): string {
	const supported = new Set(
		execFileSync('ssh', ['-Q', 'kex'], { encoding: 'utf8' })
			.split('\n')
			.map((algorithm) => algorithm.trim())
			.filter(Boolean),
	);
	const selected = GIT_SSH_KEX_ALGORITHMS.split(',').filter((algorithm) => supported.has(algorithm));
	if (selected.length === 0) {
		throw new Error('local ssh supports neither mlkem768x25519-sha256 nor ecdh-sha2-nistp384');
	}
	return selected.join(',');
}

function sshDryRunCompletesKeyExchange(peer: string): boolean {
	try {
		execFileSync(
			'ssh',
			[
				'-vvv',
				'-o',
				'BatchMode=yes',
				'-o',
				'StrictHostKeyChecking=no',
				'-o',
				'UserKnownHostsFile=/dev/null',
				'-o',
				'ConnectTimeout=10',
				'-o',
				`KexAlgorithms=${localClientKexAlgorithms()}`,
				'-T',
				`git@${peer}`,
			],
			{ encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'], timeout: 15_000 },
		);
		return true;
	} catch (error) {
		const stderr = sshErrorOutput(error);
		if (stderr.includes('no matching key exchange method') || stderr.includes('Bad SSH2 KexAlgorithms')) {
			return false;
		}
		return stderr.includes('Permission denied') || stderr.includes('Authentications that can continue');
	}
}

function sshErrorOutput(error: unknown): string {
	if (!error || typeof error !== 'object') {
		return String(error);
	}
	const stderr = 'stderr' in error ? error.stderr : '';
	const message = 'message' in error ? error.message : '';
	return `${stderr ?? ''}${message ?? ''}`;
}

function readPeerKexAlgorithms(peer: string): Promise<string[]> {
	return new Promise((resolve, reject) => {
		const socket = net.connect({ host: peer, port: 22 });
		const chunks: Buffer[] = [];
		let banner = '';
		let handshakeSent = false;
		const timer = setTimeout(() => {
			socket.destroy();
			reject(new Error(`timed out reading SSH KEXINIT from ${peer}`));
		}, 10_000);

		socket.setTimeout(10_000);
		socket.on('timeout', () => {
			socket.destroy();
			reject(new Error(`timed out reading SSH KEXINIT from ${peer}`));
		});
		socket.on('error', (error) => {
			clearTimeout(timer);
			reject(error);
		});
		socket.on('data', (chunk) => {
			chunks.push(chunk);
			let buffer = Buffer.concat(chunks);
			if (!handshakeSent) {
				const newline = buffer.indexOf(0x0a);
				if (newline === -1) {
					return;
				}
				banner = buffer.subarray(0, newline).toString('utf8');
				if (!banner.startsWith('SSH-')) {
					clearTimeout(timer);
					socket.destroy();
					reject(new Error(`unexpected SSH banner from ${peer}`));
					return;
				}
				socket.write('SSH-2.0-nao-kex-probe\r\n');
				handshakeSent = true;
				buffer = buffer.subarray(newline + 1);
				chunks.length = 0;
				if (buffer.length > 0) {
					chunks.push(buffer);
				}
			}

			const packet = readSshPacket(Buffer.concat(chunks));
			if (!packet) {
				return;
			}
			clearTimeout(timer);
			socket.end();
			try {
				resolve(kexAlgorithmsFromKexInit(packet));
			} catch (error) {
				reject(error);
			}
		});
	});
}

function readSshPacket(buffer: Buffer): Buffer | undefined {
	if (buffer.length < 5) {
		return undefined;
	}
	const packetLength = buffer.readUInt32BE(0);
	if (buffer.length < 4 + packetLength) {
		return undefined;
	}
	const paddingLength = buffer[4] ?? 0;
	return buffer.subarray(5, 4 + packetLength - paddingLength);
}

function kexAlgorithmsFromKexInit(payload: Buffer): string[] {
	if (payload[0] !== 20) {
		throw new Error('SSH peer did not send KEXINIT');
	}
	let offset = 17;
	const nameListLength = payload.readUInt32BE(offset);
	offset += 4;
	const names = payload.subarray(offset, offset + nameListLength).toString('utf8');
	return names.length === 0 ? [] : names.split(',');
}
