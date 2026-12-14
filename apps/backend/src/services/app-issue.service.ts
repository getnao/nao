import { randomUUID } from 'node:crypto';

import { TRPCError } from '@trpc/server';

import { env } from '../env';
import * as userQueries from '../queries/user.queries';
import { logger } from '../utils/logger';
import { githubApiUrl, isGithubIntegrationAvailable } from './github';

export interface AppIssueReport {
	title: string;
	description: string;
	fixAuto: boolean;
	needsPreview?: boolean;
	context: AppIssueContext;
	/** Base64 JPEG of the page, captured in the browser before the dialog opened. */
	screenshot?: string;
}

/** Only non-identifying page facts: the route template, never the URL, its ids or anything on screen. */
export interface AppIssueContext {
	route: string;
	viewport: string;
	theme: 'light' | 'dark';
}

const FROM_APP_LABEL = 'from-app';
const FIX_AUTO_LABEL = 'fix-auto';
const NEEDS_PREVIEW_LABEL = 'needs-preview';
const SCREENSHOT_BRANCH = 'app-issue-screenshots';
const JPEG_BASE64_PREFIX = '/9j/';
/** Another report created the branch between our lookup and our creation. */
const REF_ALREADY_EXISTS_STATUS = 422;

export function isAppIssueReporterEnabled(): boolean {
	const enabled = env.NAO_APP_ISSUES_ENABLED ?? env.APP_VERSION === 'dev';
	return enabled && isGithubIntegrationAvailable();
}

/** Files the issue as the user, with the token they connected through the GitHub OAuth app. */
export async function createAppIssue(userId: string, report: AppIssueReport): Promise<{ number: number; url: string }> {
	if (!isAppIssueReporterEnabled()) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'The issue reporter is disabled.' });
	}
	const token = await userQueries.getGithubToken(userId);
	if (!token) {
		throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'Connect your GitHub account first.' });
	}

	const screenshotUrl = report.screenshot ? await tryUploadScreenshot(token, report.screenshot) : undefined;
	const issue = await githubJson<{ number: number; html_url: string }>(token, '/issues', 'create the issue', {
		method: 'POST',
		body: JSON.stringify({
			title: report.title,
			body: buildIssueBody(report, screenshotUrl),
			labels: buildIssueLabels(report),
		}),
	});
	return { number: issue.number, url: issue.html_url };
}

/** A screenshot that fails to upload is dropped, so it never costs the user their report. */
async function tryUploadScreenshot(token: string, screenshot: string): Promise<string | undefined> {
	if (!screenshot.startsWith(JPEG_BASE64_PREFIX)) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'The screenshot must be a JPEG image.' });
	}
	try {
		return await uploadScreenshot(token, screenshot);
	} catch (error) {
		logger.warn(`App issue screenshot upload failed: ${error instanceof Error ? error.message : String(error)}`, {
			source: 'system',
		});
		return undefined;
	}
}

/** GitHub's API cannot attach images to issues, so screenshots are committed to an orphan branch of the issues repo. */
async function uploadScreenshot(token: string, screenshot: string): Promise<string> {
	await ensureScreenshotBranch(token);
	const path = `screenshots/${new Date().toISOString().slice(0, 10)}-${randomUUID()}.jpg`;
	const file = await githubJson<{ content: { download_url: string } }>(
		token,
		`/contents/${path}`,
		'upload the screenshot',
		{
			method: 'PUT',
			body: JSON.stringify({
				message: 'Add app issue screenshot',
				content: screenshot,
				branch: SCREENSHOT_BRANCH,
			}),
		},
	);
	return file.content.download_url;
}

async function ensureScreenshotBranch(token: string): Promise<void> {
	const branch = await githubRequest(token, `/git/ref/heads/${SCREENSHOT_BRANCH}`);
	if (branch.ok) {
		return;
	}
	if (branch.status !== 404) {
		throw githubError(branch.status, 'read the screenshot branch');
	}
	const tree = await githubJson<{ sha: string }>(token, '/git/trees', 'create the screenshot branch', {
		method: 'POST',
		body: JSON.stringify({
			tree: [
				{
					path: 'README.md',
					mode: '100644',
					type: 'blob',
					content: 'Screenshots attached to issues filed from the nao app.\n',
				},
			],
		}),
	});
	const commit = await githubJson<{ sha: string }>(token, '/git/commits', 'create the screenshot branch', {
		method: 'POST',
		body: JSON.stringify({ message: 'Start app issue screenshots', tree: tree.sha, parents: [] }),
	});
	const ref = await githubRequest(token, '/git/refs', {
		method: 'POST',
		body: JSON.stringify({ ref: `refs/heads/${SCREENSHOT_BRANCH}`, sha: commit.sha }),
	});
	if (!ref.ok && ref.status !== REF_ALREADY_EXISTS_STATUS) {
		throw githubError(ref.status, 'create the screenshot branch');
	}
}

async function githubJson<T>(token: string, path: string, action: string, init: RequestInit): Promise<T> {
	const response = await githubRequest(token, path, init);
	if (!response.ok) {
		throw githubError(response.status, action);
	}
	return (await response.json()) as T;
}

function githubRequest(token: string, path: string, init: RequestInit = {}): Promise<Response> {
	return fetch(`${githubApiUrl()}/repos/${env.NAO_APP_ISSUES_REPO}${path}`, {
		...init,
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${token}`,
			'X-GitHub-Api-Version': '2022-11-28',
		},
		signal: AbortSignal.timeout(10_000),
	});
}

function githubError(status: number, action: string): Error {
	if (status === 401) {
		return new TRPCError({ code: 'PRECONDITION_FAILED', message: 'GitHub rejected your token. Reconnect GitHub.' });
	}
	return new Error(`GitHub refused to ${action} (HTTP ${status}).`);
}

function buildIssueLabels({ fixAuto, needsPreview }: AppIssueReport): string[] {
	if (!fixAuto) {
		return [FROM_APP_LABEL];
	}
	return needsPreview ? [FROM_APP_LABEL, FIX_AUTO_LABEL, NEEDS_PREVIEW_LABEL] : [FROM_APP_LABEL, FIX_AUTO_LABEL];
}

function buildIssueBody({ description, context }: AppIssueReport, screenshotUrl: string | undefined): string {
	const contextLines = [
		`- Page: \`${context.route}\``,
		`- Version: ${env.APP_VERSION} (${env.APP_COMMIT.slice(0, 7)})`,
		`- Mode: ${env.NAO_MODE}`,
		`- Viewport: ${context.viewport}`,
		`- Theme: ${context.theme}`,
	];
	const screenshot = screenshotUrl ? ['', `![Screenshot](${screenshotUrl})`] : [];
	return [
		description.trim() || '_No description._',
		...screenshot,
		'',
		'---',
		'**App context**',
		...contextLines,
	].join('\n');
}
