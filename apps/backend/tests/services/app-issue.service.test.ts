import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({ getGithubToken: vi.fn() }));

vi.mock('../../src/queries/user.queries', () => ({ getGithubToken: mocks.getGithubToken }));

import { env } from '../../src/env';
import type { AppIssueReport } from '../../src/services/app-issue.service';
import { createAppIssue, isAppIssueReporterEnabled } from '../../src/services/app-issue.service';

const initialEnv = {
	enabled: env.NAO_APP_ISSUES_ENABLED,
	version: env.APP_VERSION,
	clientId: env.GITHUB_CLIENT_ID,
	clientSecret: env.GITHUB_CLIENT_SECRET,
};

const report: AppIssueReport = {
	title: 'Chart legend overlaps',
	description: 'The legend covers the last bar.',
	fixAuto: false,
	context: { route: '/_sidebar-layout/_chat-layout/$chatId', viewport: '1440x900', theme: 'dark' },
};

describe('app issue service', () => {
	let fetchMock: ReturnType<typeof vi.fn>;

	beforeEach(() => {
		env.NAO_APP_ISSUES_ENABLED = true;
		env.GITHUB_CLIENT_ID = 'client-id';
		env.GITHUB_CLIENT_SECRET = 'client-secret';
		mocks.getGithubToken.mockResolvedValue('user-github-token');
		fetchMock = vi
			.fn()
			.mockResolvedValue(
				Response.json({ number: 42, html_url: 'https://github.com/getnao/nao/issues/42' }, { status: 201 }),
			);
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		env.NAO_APP_ISSUES_ENABLED = initialEnv.enabled;
		env.APP_VERSION = initialEnv.version;
		env.GITHUB_CLIENT_ID = initialEnv.clientId;
		env.GITHUB_CLIENT_SECRET = initialEnv.clientSecret;
		vi.unstubAllGlobals();
		vi.clearAllMocks();
	});

	it.each([
		{ enabled: undefined, version: 'dev', clientId: 'client-id', expected: true },
		{ enabled: undefined, version: '1.4.0', clientId: 'client-id', expected: false },
		{ enabled: true, version: '1.4.0', clientId: 'client-id', expected: true },
		{ enabled: false, version: 'dev', clientId: 'client-id', expected: false },
		{ enabled: true, version: 'dev', clientId: undefined, expected: false },
	])(
		'is enabled=$expected when the flag is $enabled on $version with OAuth app $clientId',
		({ enabled, version, clientId, expected }) => {
			env.NAO_APP_ISSUES_ENABLED = enabled;
			env.APP_VERSION = version;
			env.GITHUB_CLIENT_ID = clientId;

			expect(isAppIssueReporterEnabled()).toBe(expected);
		},
	);

	it.each([
		{ fixAuto: false, needsPreview: false, labels: ['from-app'] },
		{ fixAuto: true, needsPreview: false, labels: ['from-app', 'fix-auto'] },
		{ fixAuto: true, needsPreview: true, labels: ['from-app', 'fix-auto', 'needs-preview'] },
		{ fixAuto: false, needsPreview: true, labels: ['from-app'] },
	])('creates the issue as the user with labels $labels', async ({ fixAuto, needsPreview, labels }) => {
		await expect(createAppIssue('user-id', { ...report, fixAuto, needsPreview })).resolves.toEqual({
			number: 42,
			url: 'https://github.com/getnao/nao/issues/42',
		});

		const [url, init] = fetchMock.mock.calls[0];
		const body = JSON.parse(init.body);
		expect(mocks.getGithubToken).toHaveBeenCalledWith('user-id');
		expect(url).toBe(`https://api.github.com/repos/${env.NAO_APP_ISSUES_REPO}/issues`);
		expect(init.headers.Authorization).toBe('Bearer user-github-token');
		expect(body.labels).toEqual(labels);
		expect(body.body).toContain('The legend covers the last bar.');
		expect(body.body).toContain('- Page: `/_sidebar-layout/_chat-layout/$chatId`');
	});

	it.each([
		{ name: 'the reporter is disabled', setup: () => (env.NAO_APP_ISSUES_ENABLED = false), error: 'disabled' },
		{
			name: 'the user has not connected GitHub',
			setup: () => mocks.getGithubToken.mockResolvedValue(null),
			error: 'Connect your GitHub account',
		},
	])('refuses to create an issue when $name', async ({ setup, error }) => {
		setup();

		await expect(createAppIssue('user-id', report)).rejects.toThrow(error);
		expect(fetchMock).not.toHaveBeenCalled();
	});

	describe('with a screenshot', () => {
		const screenshot = '/9j/4AAQSkZJRg==';
		const downloadUrl = 'https://raw.githubusercontent.com/getnao/nao/app-issue-screenshots/screenshots/shot.jpg';

		function routeGithub(branchStatus: number) {
			fetchMock.mockImplementation(async (url: string, init: RequestInit) => {
				const path = url.replace(`https://api.github.com/repos/${env.NAO_APP_ISSUES_REPO}`, '');
				if (path === '/git/ref/heads/app-issue-screenshots') {
					return new Response('', { status: branchStatus });
				}
				if (path.startsWith('/contents/')) {
					return Response.json({ content: { download_url: downloadUrl } }, { status: 201 });
				}
				if (path === '/issues') {
					return Response.json({ number: 42, html_url: 'https://github.com/getnao/nao/issues/42' });
				}
				return Response.json({ sha: `${init.method}${path}` }, { status: 201 });
			});
		}

		function calledPaths() {
			return fetchMock.mock.calls.map(([url, init]) => `${init.method ?? 'GET'} ${new URL(url).pathname}`);
		}

		it.each([
			{ branchStatus: 200, createsBranch: false },
			{ branchStatus: 404, createsBranch: true },
		])(
			'commits it to the screenshot branch (created=$createsBranch) and embeds it',
			async ({ branchStatus, createsBranch }) => {
				routeGithub(branchStatus);

				await createAppIssue('user-id', { ...report, screenshot });

				const repoPath = `/repos/${env.NAO_APP_ISSUES_REPO}`;
				const branchCreation = [
					`POST ${repoPath}/git/trees`,
					`POST ${repoPath}/git/commits`,
					`POST ${repoPath}/git/refs`,
				];
				expect(calledPaths()).toEqual([
					`GET ${repoPath}/git/ref/heads/app-issue-screenshots`,
					...(createsBranch ? branchCreation : []),
					expect.stringMatching(new RegExp(`^PUT ${repoPath}/contents/screenshots/[\\d-]+-[\\w-]+\\.jpg$`)),
					`POST ${repoPath}/issues`,
				]);
				const upload = JSON.parse(fetchMock.mock.calls.at(-2)[1].body);
				expect(upload).toMatchObject({ content: screenshot, branch: 'app-issue-screenshots' });
				const issue = JSON.parse(fetchMock.mock.calls.at(-1)[1].body);
				expect(issue.body).toContain(`![Screenshot](${downloadUrl})`);
			},
		);

		it('creates the branch as an orphan commit', async () => {
			routeGithub(404);

			await createAppIssue('user-id', { ...report, screenshot });

			const commit = fetchMock.mock.calls.find(([url]) => url.endsWith('/git/commits'));
			expect(JSON.parse(commit[1].body).parents).toEqual([]);
		});

		it.each([
			{
				name: 'the upload is refused',
				branchStatus: 200,
				failingPath: '/contents/',
				status: 403,
				embedded: false,
			},
			{
				name: 'another report creates the branch first',
				branchStatus: 404,
				failingPath: '/git/refs',
				status: 422,
				embedded: true,
			},
		])(
			'files the issue when $name (screenshot embedded=$embedded)',
			async ({ branchStatus, failingPath, status, embedded }) => {
				routeGithub(branchStatus);
				const routed = fetchMock.getMockImplementation()!;
				fetchMock.mockImplementation((url: string, init: RequestInit) =>
					url.includes(failingPath) ? new Response('', { status }) : routed(url, init),
				);

				await expect(createAppIssue('user-id', { ...report, screenshot })).resolves.toMatchObject({
					number: 42,
				});

				const issue = JSON.parse(fetchMock.mock.calls.at(-1)[1].body);
				expect(issue.body.includes(`![Screenshot](${downloadUrl})`)).toBe(embedded);
			},
		);

		it('refuses a screenshot that is not a JPEG', async () => {
			await expect(createAppIssue('user-id', { ...report, screenshot: 'iVBORw0KGgo=' })).rejects.toThrow('JPEG');
			expect(fetchMock).not.toHaveBeenCalled();
		});
	});

	it.each([
		{ status: 401, error: 'Reconnect GitHub' },
		{ status: 404, error: 'HTTP 404' },
	])('surfaces a GitHub $status', async ({ status, error }) => {
		fetchMock.mockResolvedValue(new Response('', { status }));

		await expect(createAppIssue('user-id', report)).rejects.toThrow(error);
	});
});
