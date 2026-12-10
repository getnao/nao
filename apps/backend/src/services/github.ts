import type { RepoBranch } from '@nao/shared/types';

import { env } from '../env';
import { GitIdentity, NAO_CO_AUTHOR, withCoAuthors } from '../utils/git-identity';
import { execGitAsync } from '../utils/git-repo';
import { escapeRegExp, sliceHead } from '../utils/utils';
import {
	configDir,
	isContextConfigFile,
	shallowestSubPath,
	SUBPATH_SCAN_IGNORED_DIRS,
	SUBPATH_SCAN_MAX_DEPTH,
} from './git-repo';

export { NAO_CO_AUTHOR };

const GITHUB_DOTCOM_URL = 'https://github.com';
const MAX_LISTED_BRANCHES = 1_000;
const LIST_BRANCHES_QUERY = `
query ($owner: String!, $name: String!, $after: String) {
	viewer { login }
	repository(owner: $owner, name: $name) {
		refs(refPrefix: "refs/heads/", first: 100, after: $after, orderBy: { field: TAG_COMMIT_DATE, direction: DESC }) {
			pageInfo { hasNextPage endCursor }
			nodes {
				name
				target {
					oid
					... on Commit { committedDate author { name user { login } } }
				}
			}
		}
	}
}`;
const GITHUB_DOTCOM_API_URL = 'https://api.github.com';

export interface GitHubRepo {
	id: number;
	name: string;
	full_name: string;
	description: string | null;
	private: boolean;
	html_url: string;
	default_branch: string;
	updated_at: string;
	owner: {
		login: string;
		avatar_url: string;
	};
}

export interface GitHubUser {
	id: number;
	login: string;
	avatar_url: string;
	name: string | null;
	email: string | null;
}

interface GithubOAuthConfig {
	clientId: string;
	clientSecret: string;
}

export function githubOAuthConfig(): GithubOAuthConfig | null {
	const { GITHUB_CLIENT_ID, GITHUB_CLIENT_SECRET } = env;
	if (!GITHUB_CLIENT_ID || !GITHUB_CLIENT_SECRET) {
		return null;
	}
	return { clientId: GITHUB_CLIENT_ID, clientSecret: GITHUB_CLIENT_SECRET };
}

export function isGithubIntegrationAvailable(): boolean {
	return githubOAuthConfig() !== null;
}

export function isGithubSsoEnabled(): boolean {
	return env.GITHUB_SSO && githubOAuthConfig() !== null;
}

export function githubBaseUrl(): string {
	return env.GITHUB_BASE_URL?.replace(/\/+$/, '') || GITHUB_DOTCOM_URL;
}

/** Defaults to `/api/v3` on GitHub Enterprise Server and the dedicated host on github.com. */
export function githubApiUrl(): string {
	if (env.GITHUB_API_URL) {
		return env.GITHUB_API_URL.replace(/\/+$/, '');
	}
	return isGithubEnterprise() ? `${githubBaseUrl()}/api/v3` : GITHUB_DOTCOM_API_URL;
}

export function githubOAuthUrl(): string {
	return `${githubBaseUrl()}/login/oauth`;
}

export function isGithubEnterprise(): boolean {
	return githubBaseUrl() !== GITHUB_DOTCOM_URL;
}

export function githubNoreplyEmail(login: string, userId?: number | string): string {
	const localPart = userId === undefined ? login : `${userId}+${login}`;
	return `${localPart}@users.noreply.${new URL(githubBaseUrl()).hostname}`;
}

/** Matches `owner/repo` in HTTPS or SSH remotes pointing at the configured GitHub host. */
export function parseGithubRemoteRepoFullName(remoteUrl: string): string | null {
	const host = escapeRegExp(githubBaseUrl().replace(/^https?:\/\//, ''));
	const match = remoteUrl.match(new RegExp(`${host}[:/]([^/\\s]+)/([^/\\s#?]+?)(?:\\.git)?/?(?:[#?].*)?$`, 'i'));
	return match ? `${match[1]}/${match[2]}` : null;
}

export function buildAuthorizationUrl(state: string): string {
	const config = githubOAuthConfig();
	if (!config) {
		throw new Error('GitHub integration is not configured');
	}
	const params = new URLSearchParams({
		client_id: config.clientId,
		scope: 'repo',
		state,
	});
	return `${githubOAuthUrl()}/authorize?${params.toString()}`;
}

export async function exchangeCodeForToken(code: string): Promise<string> {
	const config = githubOAuthConfig();
	if (!config) {
		throw new Error('GitHub integration is not configured');
	}
	const res = await fetch(`${githubOAuthUrl()}/access_token`, {
		method: 'POST',
		headers: {
			'Content-Type': 'application/json',
			Accept: 'application/json',
		},
		body: JSON.stringify({
			client_id: config.clientId,
			client_secret: config.clientSecret,
			code,
		}),
	});

	const data = (await res.json()) as { access_token?: string; error?: string; error_description?: string };
	if (data.error || !data.access_token) {
		throw new Error(data.error_description || data.error || 'Failed to exchange code for token');
	}
	return data.access_token;
}

export class GithubApiError extends Error {
	constructor(readonly status: number) {
		super(`GitHub API error: ${status}`);
	}
}

export async function getUser(token: string): Promise<GitHubUser> {
	const res = await fetch(`${githubApiUrl()}/user`, {
		headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
	});
	if (!res.ok) {
		throw new GithubApiError(res.status);
	}
	return res.json() as Promise<GitHubUser>;
}

export async function listRepos(
	token: string,
	opts?: { page?: number; perPage?: number; search?: string },
): Promise<{ repos: GitHubRepo[]; hasMore: boolean }> {
	const page = opts?.page ?? 1;
	const perPage = opts?.perPage ?? 30;

	if (opts?.search) {
		return searchRepos(token, opts.search, page, perPage);
	}

	const params = new URLSearchParams({
		sort: 'updated',
		direction: 'desc',
		per_page: String(perPage),
		page: String(page),
	});

	const res = await fetch(`${githubApiUrl()}/user/repos?${params}`, {
		headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
	});
	if (!res.ok) {
		throw new Error(`GitHub API error: ${res.status}`);
	}

	const repos = (await res.json()) as GitHubRepo[];
	const linkHeader = res.headers.get('link');
	const hasMore = !!linkHeader?.includes('rel="next"');

	return { repos, hasMore };
}

async function searchRepos(
	token: string,
	query: string,
	page: number,
	perPage: number,
): Promise<{ repos: GitHubRepo[]; hasMore: boolean }> {
	const lowerQuery = query.toLowerCase();
	const matched: GitHubRepo[] = [];
	const needed = page * perPage + 1;
	let fetchPage = 1;
	const maxPages = 5;

	while (fetchPage <= maxPages) {
		const params = new URLSearchParams({
			sort: 'updated',
			direction: 'desc',
			per_page: '100',
			page: String(fetchPage),
		});

		const res = await fetch(`${githubApiUrl()}/user/repos?${params}`, {
			headers: { Authorization: `Bearer ${token}`, Accept: 'application/vnd.github+json' },
		});
		if (!res.ok) {
			throw new Error(`GitHub API error: ${res.status}`);
		}

		const repos = (await res.json()) as GitHubRepo[];
		for (const r of repos) {
			if (r.full_name.toLowerCase().includes(lowerQuery) || r.description?.toLowerCase().includes(lowerQuery)) {
				matched.push(r);
			}
		}

		if (matched.length >= needed || !res.headers.get('link')?.includes('rel="next"')) {
			break;
		}
		fetchPage++;
	}

	const start = (page - 1) * perPage;
	return {
		repos: matched.slice(start, start + perPage),
		hasMore: matched.length > start + perPage,
	};
}

export function authenticatedRepoUrl(token: string, repoFullName: string): string {
	const baseWithCredentials = githubBaseUrl().replace(
		/^https?:\/\//,
		(scheme) => `${scheme}x-access-token:${token}@`,
	);
	return `${baseWithCredentials}/${repoFullName}.git`;
}

export function publicRepoUrl(repoFullName: string): string {
	return `${githubBaseUrl()}/${repoFullName}.git`;
}

export async function validateRepositoryAccess(token: string, repoFullName: string): Promise<void> {
	await githubFetchJson(token, `/repos/${repoFullName}/branches?per_page=1`);
}

export async function validateRepositoryBranch(token: string, repoFullName: string, branch: string): Promise<void> {
	await validateRepositoryAccess(token, repoFullName);
	await githubFetchJson(token, `/repos/${repoFullName}/branches/${encodeURIComponent(branch)}`);
}

export async function cloneRepo(token: string, fullName: string, targetDir: string, branch?: string): Promise<void> {
	const cloneUrl = authenticatedRepoUrl(token, fullName);
	const cleanUrl = publicRepoUrl(fullName);
	await execGitAsync(['clone', '--depth', '1', ...(branch ? ['--branch', branch] : []), cloneUrl, targetDir], {
		timeout: 120_000,
	});
	await execGitAsync(['remote', 'set-url', 'origin', cleanUrl], {
		cwd: targetDir,
		timeout: 5_000,
	});
}

export interface GitInfo {
	isGitRepo: boolean;
	isGithub: boolean;
	repoFullName: string | null;
	branch: string | null;
	lastCommitMessage: string | null;
	lastCommitDate: string | null;
}

export async function getGitInfo(projectDir: string): Promise<GitInfo> {
	const empty: GitInfo = {
		isGitRepo: false,
		isGithub: false,
		repoFullName: null,
		branch: null,
		lastCommitMessage: null,
		lastCommitDate: null,
	};

	try {
		const { stdout } = await execGitAsync(['remote', 'get-url', 'origin'], { cwd: projectDir, timeout: 5_000 });
		const remoteUrl = stdout.toString().trim();
		const repoFullName = parseGithubRemoteRepoFullName(remoteUrl);
		const [branch, lastCommitMessage, lastCommitDate] = await Promise.all([
			readCurrentBranch(projectDir),
			readOptionalGitValue(projectDir, ['log', '-1', '--format=%s']),
			readOptionalGitValue(projectDir, ['log', '-1', '--format=%cI']),
		]);

		return {
			isGitRepo: true,
			isGithub: !!repoFullName,
			repoFullName,
			branch,
			lastCommitMessage,
			lastCommitDate,
		};
	} catch {
		return empty;
	}
}

async function readCurrentBranch(projectDir: string): Promise<string | null> {
	const branch = await readOptionalGitValue(projectDir, ['rev-parse', '--abbrev-ref', 'HEAD']);
	return branch && branch !== 'HEAD' ? branch : null;
}

async function readOptionalGitValue(projectDir: string, args: string[]): Promise<string | null> {
	try {
		const { stdout } = await execGitAsync(args, { cwd: projectDir, timeout: 5_000 });
		return stdout.toString().trim();
	} catch {
		return null;
	}
}

export async function removeOriginRemote(projectDir: string): Promise<void> {
	await execGitAsync(['remote', 'remove', 'origin'], {
		cwd: projectDir,
		timeout: 5_000,
	});
}

export async function getUserGitIdentity(token: string): Promise<GitIdentity> {
	const user = await getUser(token);
	return {
		name: user.name ?? user.login,
		email: githubNoreplyEmail(user.login, user.id),
	};
}

export async function commitAllAndPushBranch(args: {
	token: string;
	repoFullName: string;
	dir: string;
	branch: string;
	message: string;
	author: GitIdentity;
	coAuthors?: GitIdentity[];
}): Promise<string> {
	const { token, repoFullName, dir, branch, message, author, coAuthors = [] } = args;
	const opts = { cwd: dir, timeout: 120_000 };

	const identity = {
		GIT_AUTHOR_NAME: author.name,
		GIT_AUTHOR_EMAIL: author.email,
		GIT_COMMITTER_NAME: author.name,
		GIT_COMMITTER_EMAIL: author.email,
	};

	await execGitAsync(['checkout', '-b', branch], opts);
	await execGitAsync(['add', '-A'], opts);
	await execGitAsync(['commit', '-m', withCoAuthors(message, coAuthors)], {
		...opts,
		env: { ...process.env, ...identity },
	});

	return pushBranch({ token, repoFullName, dir, branch });
}

export async function pushBranch(args: {
	token: string;
	repoFullName: string;
	dir: string;
	branch: string;
}): Promise<string> {
	const { stdout } = await execGitAsync(
		['push', authenticatedRepoUrl(args.token, args.repoFullName), `HEAD:refs/heads/${args.branch}`],
		{
			cwd: args.dir,
			timeout: 120_000,
		},
	);
	return stdout.toString();
}

const GITHUB_API_TIMEOUT_MS = 20_000;

export interface GithubIssueSummary {
	number: number;
	title: string;
	state: 'open' | 'closed';
	html_url: string;
	user: string | null;
	labels: string[];
	comments: number;
	created_at: string;
	updated_at: string;
	is_pull_request: boolean;
}

export interface GithubIssueDetail extends GithubIssueSummary {
	body: string | null;
	assignees: string[];
	milestone: string | null;
	comments_body?: GithubComment[];
}

export interface GithubPullRequestSummary {
	number: number;
	title: string;
	state: 'open' | 'closed' | 'merged';
	html_url: string;
	user: string | null;
	labels: string[];
	draft: boolean;
	base: string;
	head: string;
	created_at: string;
	updated_at: string;
	merged_at: string | null;
}

export interface GithubPullRequestDetail extends GithubPullRequestSummary {
	body: string | null;
	additions: number;
	deletions: number;
	changed_files: number;
	mergeable: boolean | null;
	comments_body?: GithubComment[];
	diff?: string;
}

export interface GithubComment {
	id: number;
	user: string | null;
	created_at: string;
	body: string;
	html_url: string;
}

export interface GithubSearchHit {
	repository: string;
	number: number;
	title: string;
	state: 'open' | 'closed';
	html_url: string;
	is_pull_request: boolean;
	updated_at: string;
}

export interface GithubFileContent {
	path: string;
	ref: string | null;
	size: number;
	encoding: 'utf-8' | 'base64' | 'binary';
	content: string;
	html_url: string;
}

export interface ListIssuesOptions {
	state?: 'open' | 'closed' | 'all';
	labels?: string;
	perPage?: number;
	page?: number;
}

export interface ListPullRequestsOptions {
	state?: 'open' | 'closed' | 'all';
	perPage?: number;
	page?: number;
}

export interface SearchOptions {
	perPage?: number;
	page?: number;
}

export interface CreateIssueInput {
	title: string;
	body?: string;
	labels?: string[];
	assignees?: string[];
}

export interface CreatePullRequestInput {
	title: string;
	head: string;
	base: string;
	body?: string;
	draft?: boolean;
}

export async function listIssues(
	token: string,
	repo: string,
	options: ListIssuesOptions = {},
): Promise<GithubIssueSummary[]> {
	const params = new URLSearchParams({
		state: options.state ?? 'open',
		per_page: String(clampPerPage(options.perPage)),
		page: String(options.page ?? 1),
	});
	if (options.labels) {
		params.set('labels', options.labels);
	}

	const data = await githubFetchJson<RawIssue[]>(token, `/repos/${repo}/issues?${params}`);
	return data.filter((issue) => !issue.pull_request).map(toIssueSummary);
}

export async function getIssue(
	token: string,
	repo: string,
	number: number,
	options: { includeComments?: boolean } = {},
): Promise<GithubIssueDetail> {
	const issue = await githubFetchJson<RawIssue>(token, `/repos/${repo}/issues/${number}`);
	const detail: GithubIssueDetail = {
		...toIssueSummary(issue),
		body: issue.body ?? null,
		assignees: (issue.assignees ?? []).map((a) => a.login),
		milestone: issue.milestone?.title ?? null,
	};

	if (options.includeComments) {
		detail.comments_body = await listIssueComments(token, repo, number);
	}
	return detail;
}

export async function listIssueComments(token: string, repo: string, number: number): Promise<GithubComment[]> {
	const data = await githubFetchJson<RawComment[]>(token, `/repos/${repo}/issues/${number}/comments?per_page=100`);
	return data.map(toComment);
}

export async function listPullRequests(
	token: string,
	repo: string,
	options: ListPullRequestsOptions = {},
): Promise<GithubPullRequestSummary[]> {
	const params = new URLSearchParams({
		state: options.state ?? 'open',
		per_page: String(clampPerPage(options.perPage)),
		page: String(options.page ?? 1),
		sort: 'updated',
		direction: 'desc',
	});

	const data = await githubFetchJson<RawPullRequest[]>(token, `/repos/${repo}/pulls?${params}`);
	return data.map(toPullRequestSummary);
}

export async function getPullRequest(
	token: string,
	repo: string,
	number: number,
	options: { includeComments?: boolean; includeDiff?: boolean } = {},
): Promise<GithubPullRequestDetail> {
	const pr = await githubFetchJson<RawPullRequest>(token, `/repos/${repo}/pulls/${number}`);
	const detail: GithubPullRequestDetail = {
		...toPullRequestSummary(pr),
		body: pr.body ?? null,
		additions: pr.additions ?? 0,
		deletions: pr.deletions ?? 0,
		changed_files: pr.changed_files ?? 0,
		mergeable: pr.mergeable ?? null,
	};

	if (options.includeComments) {
		detail.comments_body = await listIssueComments(token, repo, number);
	}
	if (options.includeDiff) {
		detail.diff = await getPullRequestDiff(token, repo, number);
	}
	return detail;
}

export async function getPullRequestDiff(token: string, repo: string, number: number): Promise<string> {
	const res = await githubFetch(token, `/repos/${repo}/pulls/${number}`, {
		headers: { Accept: 'application/vnd.github.v3.diff' },
	});
	const text = await res.text();
	return truncate(text, 60_000);
}

export async function searchIssues(
	token: string,
	query: string,
	options: SearchOptions = {},
): Promise<GithubSearchHit[]> {
	const params = new URLSearchParams({
		q: query,
		per_page: String(clampPerPage(options.perPage)),
		page: String(options.page ?? 1),
	});

	const data = await githubFetchJson<RawSearchResponse>(token, `/search/issues?${params}`);
	return data.items.map((item) => ({
		repository: extractRepoFromIssueUrl(item.repository_url),
		number: item.number,
		title: item.title,
		state: item.state,
		html_url: item.html_url,
		is_pull_request: !!item.pull_request,
		updated_at: item.updated_at,
	}));
}

export async function getFileContent(
	token: string,
	repo: string,
	path: string,
	ref?: string,
): Promise<GithubFileContent> {
	const params = ref ? `?ref=${encodeURIComponent(ref)}` : '';
	const data = await githubFetchJson<RawFileContent>(token, `/repos/${repo}/contents/${encodePath(path)}${params}`);
	if (Array.isArray(data) || data.type !== 'file') {
		throw new Error(`Path "${path}" is not a file in ${repo}.`);
	}

	const raw = Buffer.from(data.content, 'base64');
	const text = raw.toString('utf-8');
	const isText = !text.includes('\u0000');

	return {
		path: data.path,
		ref: ref ?? null,
		size: data.size,
		encoding: isText ? 'utf-8' : 'base64',
		content: isText ? truncate(text, 60_000) : data.content,
		html_url: data.html_url,
	};
}

/** Ceiling on serial Trees API round-trips so resolving a truncated monorepo can't fan out unbounded or hit rate limits. */
const SUBPATH_SCAN_MAX_TREE_REQUESTS = 150;
/** How many `GET /git/trees/{sha}` lookups run in parallel per level of the fallback walk. */
const SUBPATH_SCAN_CONCURRENCY = 8;

export class IncompleteContextConfigScanError extends Error {
	constructor(repo: string) {
		super(
			`Could not determine the nao_config.yaml location in ${repo}: the repository has more candidate directories than the scan budget allows.`,
		);
		this.name = 'IncompleteContextConfigScanError';
	}
}

export async function findContextConfigSubPath(token: string, repo: string): Promise<string> {
	try {
		const { default_branch } = await githubFetchJson<{ default_branch: string }>(token, `/repos/${repo}`);
		const tree = await githubFetchJson<RawGitTree>(
			token,
			`/repos/${repo}/git/trees/${encodeURIComponent(default_branch)}?recursive=1`,
		);
		if (tree.truncated) {
			return await walkForContextConfigSubPath(token, repo, default_branch);
		}
		const dirs = tree.tree
			.filter((entry) => entry.type === 'blob' && isContextConfigFile(entry.path))
			.map((entry) => configDir(entry.path));
		return shallowestSubPath(dirs);
	} catch (error) {
		if (error instanceof IncompleteContextConfigScanError) {
			throw error;
		}
		return '';
	}
}

/** Fallback for repos whose recursive tree is truncated: walks the tree one directory level at a time and returns the shallowest directory holding the config. */
async function walkForContextConfigSubPath(token: string, repo: string, rootSha: string): Promise<string> {
	let level: { sha: string; prefix: string }[] = [{ sha: rootSha, prefix: '' }];
	let remainingRequests = SUBPATH_SCAN_MAX_TREE_REQUESTS;
	for (let depth = 0; depth <= SUBPATH_SCAN_MAX_DEPTH && level.length > 0; depth++) {
		const scanned = level.slice(0, remainingRequests);
		remainingRequests -= scanned.length;

		const matches: string[] = [];
		const next: { sha: string; prefix: string }[] = [];
		for (const { dir, tree } of await fetchTreesInBatches(token, repo, scanned)) {
			for (const entry of tree.tree) {
				if (entry.type === 'blob' && isContextConfigFile(entry.path)) {
					matches.push(dir.prefix);
				} else if (entry.type === 'tree' && entry.sha && !SUBPATH_SCAN_IGNORED_DIRS.has(entry.path)) {
					next.push({ sha: entry.sha, prefix: dir.prefix ? `${dir.prefix}/${entry.path}` : entry.path });
				}
			}
		}
		if (matches.length > 0) {
			return shallowestSubPath(matches);
		}
		if (scanned.length < level.length) {
			throw new IncompleteContextConfigScanError(repo);
		}
		level = next;
	}
	return '';
}

type TreeLookup = { dir: { sha: string; prefix: string }; tree: RawGitTree };

/** Fetches each directory's tree with a fixed concurrency ceiling to keep the round-trips bounded. */
async function fetchTreesInBatches(
	token: string,
	repo: string,
	dirs: { sha: string; prefix: string }[],
): Promise<TreeLookup[]> {
	const results: TreeLookup[] = [];
	for (let i = 0; i < dirs.length; i += SUBPATH_SCAN_CONCURRENCY) {
		const batch = dirs.slice(i, i + SUBPATH_SCAN_CONCURRENCY);
		const trees = await Promise.all(
			batch.map(async (dir) => ({
				dir,
				tree: await githubFetchJson<RawGitTree>(
					token,
					`/repos/${repo}/git/trees/${encodeURIComponent(dir.sha)}`,
				),
			})),
		);
		results.push(...trees);
	}
	return results;
}

export async function createIssue(
	token: string,
	repo: string,
	input: CreateIssueInput,
): Promise<{ number: number; html_url: string }> {
	const data = await githubFetchJson<{ number: number; html_url: string }>(token, `/repos/${repo}/issues`, {
		method: 'POST',
		body: JSON.stringify(input),
	});
	return { number: data.number, html_url: data.html_url };
}

/** Extracts the `owner/repo` and PR number from a GitHub pull request URL. */
export function parsePullRequestUrl(url: string): { repo: string; number: number } | null {
	let parsedUrl: URL;
	let parsedBase: URL;
	try {
		parsedUrl = new URL(url);
		parsedBase = new URL(githubBaseUrl());
	} catch {
		return null;
	}
	if (parsedUrl.protocol !== parsedBase.protocol || parsedUrl.host !== parsedBase.host) {
		return null;
	}

	const basePath = parsedBase.pathname.replace(/\/+$/, '');
	if (!parsedUrl.pathname.startsWith(`${basePath}/`)) {
		return null;
	}
	const match = parsedUrl.pathname.slice(basePath.length).match(/^\/([^/]+\/[^/]+)\/pull\/(\d+)$/);
	if (!match) {
		return null;
	}
	return { repo: match[1], number: Number(match[2]) };
}

export async function createPullRequest(
	token: string,
	repo: string,
	input: CreatePullRequestInput,
	apiBaseUrl = githubApiUrl(),
): Promise<{ number: number; html_url: string }> {
	const data = await githubFetchJson<{ number: number; html_url: string }>(
		token,
		`${apiBaseUrl}/repos/${repo}/pulls`,
		{
			method: 'POST',
			body: JSON.stringify(input),
		},
	);
	return { number: data.number, html_url: data.html_url };
}

export async function findOpenPullRequest(
	token: string,
	repo: string,
	branch: string,
	apiBaseUrl = githubApiUrl(),
): Promise<{ url: string } | null> {
	const owner = repo.split('/')[0];
	const params = new URLSearchParams({
		state: 'open',
		head: `${owner}:${branch}`,
		per_page: '1',
	});
	const pullRequests = await githubFetchJson<RawPullRequest[]>(token, `${apiBaseUrl}/repos/${repo}/pulls?${params}`);
	return pullRequests[0] ? { url: pullRequests[0].html_url } : null;
}

export async function findPullRequestByBranch(
	token: string,
	repo: string,
	branch: string,
): Promise<{
	url: string;
	state: 'open' | 'closed' | 'merged';
	mergedAt: string | null;
	closedAt: string | null;
} | null> {
	const owner = repo.split('/')[0];
	const pullRequest =
		(await findPullRequestForBranch(token, repo, `${owner}:${branch}`, 'open')) ??
		(await findPullRequestForBranch(token, repo, `${owner}:${branch}`, 'closed'));
	if (!pullRequest) {
		return null;
	}
	return {
		url: pullRequest.html_url,
		state: pullRequest.merged_at ? 'merged' : pullRequest.state,
		mergedAt: pullRequest.merged_at,
		closedAt: pullRequest.closed_at,
	};
}

/**
 * The branches of a repository, most recently committed first, with the account that made each last commit. GitHub
 * links commit emails to accounts, which tells the user's branches apart better than comparing emails. Null when the
 * repository has too many branches to list them all.
 */
export async function listBranches(token: string, repoFullName: string): Promise<RepoBranch[] | null> {
	const [owner, name] = repoFullName.split('/');
	const branches: RepoBranch[] = [];
	let after: string | null = null;
	do {
		const data: RawBranchesQueryResult = await githubGraphql(token, LIST_BRANCHES_QUERY, { owner, name, after });
		const refs = data.repository?.refs;
		if (!refs) {
			throw new Error(`GitHub repository not found: ${repoFullName}`);
		}
		branches.push(...refs.nodes.map((ref) => toRepoBranch(ref, data.viewer.login)));
		after = refs.pageInfo.hasNextPage ? refs.pageInfo.endCursor : null;
	} while (after && branches.length < MAX_LISTED_BRANCHES);
	return after ? null : branches;
}

export function githubGraphqlUrl(): string {
	if (env.GITHUB_API_URL) {
		return `${env.GITHUB_API_URL.replace(/\/+$/, '').replace(/\/v3$/, '')}/graphql`;
	}
	return isGithubEnterprise() ? `${githubBaseUrl()}/api/graphql` : `${GITHUB_DOTCOM_API_URL}/graphql`;
}

async function githubGraphql<T>(token: string, query: string, variables: Record<string, unknown>): Promise<T> {
	const res = await githubFetch(token, githubGraphqlUrl(), {
		method: 'POST',
		body: JSON.stringify({ query, variables }),
	});
	const result = (await res.json()) as { data?: T; errors?: { message: string }[] };
	if (!result.data || result.errors?.length) {
		throw new Error(`GitHub API error: ${result.errors?.map((error) => error.message).join('; ') ?? 'no data'}`);
	}
	return result.data;
}

function toRepoBranch(ref: RawBranchRef, viewerLogin: string): RepoBranch {
	const author = ref.target.author;
	const login = author?.user?.login ?? null;
	return {
		name: ref.name,
		commit: ref.target.oid,
		author: author ? { name: author.name ?? login ?? '', login } : null,
		committedAt: ref.target.committedDate ?? null,
		isMine: login !== null && login.toLowerCase() === viewerLogin.toLowerCase(),
	};
}

async function findPullRequestForBranch(
	token: string,
	repo: string,
	head: string,
	state: 'open' | 'closed',
): Promise<RawPullRequest | null> {
	const params = new URLSearchParams({
		head,
		state,
		sort: 'updated',
		direction: 'desc',
		per_page: '1',
	});
	const pullRequests = await githubFetchJson<RawPullRequest[]>(token, `/repos/${repo}/pulls?${params}`);
	return pullRequests[0] ?? null;
}

export async function createIssueOrPullRequestComment(
	token: string,
	repo: string,
	number: number,
	body: string,
): Promise<{ id: number; html_url: string }> {
	const data = await githubFetchJson<{ id: number; html_url: string }>(
		token,
		`/repos/${repo}/issues/${number}/comments`,
		{
			method: 'POST',
			body: JSON.stringify({ body }),
		},
	);
	return { id: data.id, html_url: data.html_url };
}

async function githubFetchJson<T>(token: string, path: string, init: RequestInit = {}): Promise<T> {
	const res = await githubFetch(token, path, init);
	return res.json() as Promise<T>;
}

async function githubFetch(token: string, path: string, init: RequestInit = {}): Promise<Response> {
	const url = path.startsWith('http') ? path : `${githubApiUrl()}${path}`;
	const res = await fetch(url, {
		...init,
		signal: AbortSignal.timeout(GITHUB_API_TIMEOUT_MS),
		headers: {
			Authorization: `Bearer ${token}`,
			Accept: 'application/vnd.github+json',
			'X-GitHub-Api-Version': '2022-11-28',
			...(init.body ? { 'Content-Type': 'application/json' } : {}),
			...init.headers,
		},
	});
	if (!res.ok) {
		const body = await res.text().catch(() => '');
		throw new Error(`GitHub API ${res.status} ${res.statusText}: ${truncate(body, 500)}`);
	}
	return res;
}

interface RawUser {
	login: string;
}

interface RawBranchesQueryResult {
	viewer: { login: string };
	repository: {
		refs: {
			pageInfo: { hasNextPage: boolean; endCursor: string | null };
			nodes: RawBranchRef[];
		} | null;
	} | null;
}

interface RawBranchRef {
	name: string;
	target: {
		oid: string;
		committedDate?: string;
		author?: { name: string | null; user: { login: string } | null } | null;
	};
}

interface RawLabel {
	name: string;
}

interface RawIssue {
	number: number;
	title: string;
	state: 'open' | 'closed';
	html_url: string;
	user: RawUser | null;
	labels: RawLabel[];
	comments: number;
	created_at: string;
	updated_at: string;
	body?: string | null;
	assignees?: RawUser[];
	milestone?: { title: string } | null;
	pull_request?: unknown;
}

interface RawPullRequest extends RawIssue {
	draft: boolean;
	merged_at: string | null;
	closed_at: string | null;
	additions?: number;
	deletions?: number;
	changed_files?: number;
	mergeable?: boolean | null;
	base: { ref: string };
	head: { ref: string };
}

interface RawComment {
	id: number;
	user: RawUser | null;
	created_at: string;
	body: string;
	html_url: string;
}

interface RawSearchResponse {
	items: Array<{
		number: number;
		title: string;
		state: 'open' | 'closed';
		html_url: string;
		updated_at: string;
		repository_url: string;
		pull_request?: unknown;
	}>;
}

interface RawFileContent {
	type: 'file' | 'dir' | 'symlink' | 'submodule';
	path: string;
	size: number;
	content: string;
	html_url: string;
}

interface RawGitTree {
	tree: Array<{ path: string; type: 'blob' | 'tree' | 'commit'; sha?: string }>;
	truncated: boolean;
}

function toIssueSummary(issue: RawIssue): GithubIssueSummary {
	return {
		number: issue.number,
		title: issue.title,
		state: issue.state,
		html_url: issue.html_url,
		user: issue.user?.login ?? null,
		labels: issue.labels.map((label) => label.name),
		comments: issue.comments,
		created_at: issue.created_at,
		updated_at: issue.updated_at,
		is_pull_request: !!issue.pull_request,
	};
}

function toPullRequestSummary(pr: RawPullRequest): GithubPullRequestSummary {
	return {
		number: pr.number,
		title: pr.title,
		state: pr.merged_at ? 'merged' : pr.state,
		html_url: pr.html_url,
		user: pr.user?.login ?? null,
		labels: pr.labels.map((label) => label.name),
		draft: pr.draft,
		base: pr.base.ref,
		head: pr.head.ref,
		created_at: pr.created_at,
		updated_at: pr.updated_at,
		merged_at: pr.merged_at,
	};
}

function toComment(comment: RawComment): GithubComment {
	return {
		id: comment.id,
		user: comment.user?.login ?? null,
		created_at: comment.created_at,
		body: truncate(comment.body, 4_000),
		html_url: comment.html_url,
	};
}

function clampPerPage(value: number | undefined): number {
	const requested = value ?? 20;
	return Math.max(1, Math.min(50, requested));
}

function truncate(text: string, max: number): string {
	if (text.length <= max) {
		return text;
	}
	const kept = sliceHead(text, max);
	return `${kept}\n... [truncated ${text.length - kept.length} characters]`;
}

function encodePath(path: string): string {
	return path
		.split('/')
		.map((segment) => encodeURIComponent(segment))
		.join('/');
}

function extractRepoFromIssueUrl(url: string): string {
	const match = url.match(/repos\/([^/]+\/[^/]+)$/);
	return match?.[1] ?? '';
}
