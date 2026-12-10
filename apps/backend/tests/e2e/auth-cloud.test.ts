import type { Page } from 'puppeteer-core';
import { describe, expect, it } from 'vitest';

import { submitAuthForm, useE2eBrowser, waitForPath } from '../helpers/e2e-browser';
import { useE2eStack } from '../helpers/e2e-server';
import { findLink } from '../helpers/fake-smtp-server';

const stack = useE2eStack({
	mail: true,
	env: {
		NAO_MODE: 'cloud',
		NAO_DEFAULT_PROJECT_PATH: '',
		ENABLE_USER_SIGNUP: 'true',
		CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING: 'true',
	},
});
const browser = useE2eBrowser();
const owner = { name: 'Owner', email: 'owner@acme-e2e.com', password: 'owner-password-1234' };

describe('cloud signup', () => {
	it('signs a new user in from the verification email', async () => {
		const { page } = browser;
		await page.goto(stack.server.baseUrl);
		await waitForPath(page, '/signup');

		const email = stack.mail.nextEmail(owner.email, 'Verify your email');
		await submitAuthForm(page, owner);
		await page.waitForSelector('::-p-text(Check your inbox)');
		await page.goto(findLink(await email, '/verify-email'));

		await page.waitForSelector('::-p-text(Email verified)');
		expect(await readSessionEmail(page)).toBe(owner.email);
	});

	it('sends a new verification email when an unverified user logs in', async () => {
		const { page } = browser;
		const user = { name: 'Late', email: 'late@acme-e2e.com', password: 'late-password-1234' };
		const signupEmail = stack.mail.nextEmail(user.email, 'Verify your email');
		expect((await stack.client().signUp(user)).ok).toBe(true);
		await signupEmail;
		await page.goto(`${stack.server.baseUrl}/login`);

		const email = stack.mail.nextEmail(user.email, 'Verify your email');
		await submitAuthForm(page, { email: user.email, password: user.password });
		await page.waitForSelector('::-p-text(Check your inbox)');

		expect(findLink(await email, '/verify-email')).toContain('token=');
		expect(await readSessionEmail(page)).toBeNull();
	});

	it('refuses a disposable email', async () => {
		const { page } = browser;
		await page.goto(`${stack.server.baseUrl}/signup`);

		await submitAuthForm(page, {
			name: 'Burner',
			email: 'burner@mailinator.com',
			password: 'burner-password-1234',
		});

		await page.waitForSelector('::-p-text(We have encountered an error)');
	});

	it('answers a signup with a taken email like any other, and tells the owner instead', async () => {
		const { page } = browser;
		await page.goto(`${stack.server.baseUrl}/signup`);

		const email = stack.mail.nextEmail(owner.email, 'You already have an account');
		await submitAuthForm(page, { name: 'Impostor', email: owner.email, password: 'impostor-password-1234' });
		await page.waitForSelector('::-p-text(Check your inbox)');

		await email;
		expect((await stack.client().signIn(owner)).ok).toBe(true);
	});
});

async function readSessionEmail(page: Page): Promise<string | null> {
	return page.evaluate(async () => {
		const session = await fetch('/api/auth/get-session').then((response) => response.json());
		return session?.user?.email ?? null;
	});
}
