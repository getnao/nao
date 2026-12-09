import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { env } from '../../src/env';
import type { AppIssueReport } from '../../src/services/app-issue.service';
import { createAppIssue, isAppIssueReporterEnabled } from '../../src/services/app-issue.service';

const initialEnv = {
	enabled: env.NAO_APP_ISSUES_ENABLED,
	token: env.NAO_APP_ISSUES_GITHUB_TOKEN,
	version: env.APP_VERSION,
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
		env.NAO_APP_ISSUES_GITHUB_TOKEN = 'github-token';
		fetchMock = vi
			.fn()
			.mockResolvedValue(
				Response.json({ number: 42, html_url: 'https://github.com/getnao/nao/issues/42' }, { status: 201 }),
			);
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		env.NAO_APP_ISSUES_ENABLED = initialEnv.enabled;
		env.NAO_APP_ISSUES_GITHUB_TOKEN = initialEnv.token;
		env.APP_VERSION = initialEnv.version;
		vi.unstubAllGlobals();
	});

	it.each([
		{ enabled: undefined, version: 'dev', token: 'github-token', expected: true },
		{ enabled: undefined, version: '1.4.0', token: 'github-token', expected: false },
		{ enabled: true, version: '1.4.0', token: 'github-token', expected: true },
		{ enabled: false, version: 'dev', token: 'github-token', expected: false },
		{ enabled: true, version: 'dev', token: undefined, expected: false },
	])('is enabled=$expected when the flag is $enabled on $version', ({ enabled, version, token, expected }) => {
		env.NAO_APP_ISSUES_ENABLED = enabled;
		env.APP_VERSION = version;
		env.NAO_APP_ISSUES_GITHUB_TOKEN = token;

		expect(isAppIssueReporterEnabled()).toBe(expected);
	});

	it.each([
		{ fixAuto: false, labels: ['from-app'] },
		{ fixAuto: true, labels: ['from-app', 'fix-auto'] },
	])('creates the issue with labels $labels', async ({ fixAuto, labels }) => {
		await expect(createAppIssue({ ...report, fixAuto })).resolves.toEqual({
			number: 42,
			url: 'https://github.com/getnao/nao/issues/42',
		});

		const [url, init] = fetchMock.mock.calls[0];
		const body = JSON.parse(init.body);
		expect(url).toBe(`https://api.github.com/repos/${env.NAO_APP_ISSUES_REPO}/issues`);
		expect(init.headers.Authorization).toBe('Bearer github-token');
		expect(body.labels).toEqual(labels);
		expect(body.body).toContain('The legend covers the last bar.');
		expect(body.body).toContain('- Page: `/_sidebar-layout/_chat-layout/$chatId`');
	});

	it('refuses to create an issue when disabled', async () => {
		env.NAO_APP_ISSUES_ENABLED = false;

		await expect(createAppIssue(report)).rejects.toThrow('disabled');
		expect(fetchMock).not.toHaveBeenCalled();
	});

	it('surfaces a GitHub error status', async () => {
		fetchMock.mockResolvedValue(new Response('Bad credentials', { status: 401 }));

		await expect(createAppIssue(report)).rejects.toThrow('HTTP 401');
	});
});
