import { TRPCError } from '@trpc/server';

import { env } from '../env';
import * as userQueries from '../queries/user.queries';
import { githubApiUrl, isGithubIntegrationAvailable } from './github';

export interface AppIssueReport {
	title: string;
	description: string;
	fixAuto: boolean;
	context: AppIssueContext;
}

/** Only non-identifying page facts: the route template, never the URL, its ids or anything on screen. */
export interface AppIssueContext {
	route: string;
	viewport: string;
	theme: 'light' | 'dark';
}

const FROM_APP_LABEL = 'from-app';
const FIX_AUTO_LABEL = 'fix-auto';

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

	const response = await fetch(`${githubApiUrl()}/repos/${env.NAO_APP_ISSUES_REPO}/issues`, {
		method: 'POST',
		headers: {
			Accept: 'application/vnd.github+json',
			Authorization: `Bearer ${token}`,
			'X-GitHub-Api-Version': '2022-11-28',
		},
		body: JSON.stringify({
			title: report.title,
			body: buildIssueBody(report),
			labels: report.fixAuto ? [FROM_APP_LABEL, FIX_AUTO_LABEL] : [FROM_APP_LABEL],
		}),
		signal: AbortSignal.timeout(10_000),
	});
	if (response.status === 401) {
		throw new TRPCError({ code: 'PRECONDITION_FAILED', message: 'GitHub rejected your token. Reconnect GitHub.' });
	}
	if (!response.ok) {
		throw new Error(`GitHub refused to create the issue (HTTP ${response.status}).`);
	}

	const issue = (await response.json()) as { number: number; html_url: string };
	return { number: issue.number, url: issue.html_url };
}

function buildIssueBody({ description, context }: AppIssueReport): string {
	const contextLines = [
		`- Page: \`${context.route}\``,
		`- Version: ${env.APP_VERSION} (${env.APP_COMMIT.slice(0, 7)})`,
		`- Mode: ${env.NAO_MODE}`,
		`- Viewport: ${context.viewport}`,
		`- Theme: ${context.theme}`,
	];
	return [description.trim() || '_No description._', '', '---', '**App context**', ...contextLines].join('\n');
}
