import { describe, expect, it } from 'vitest';

import { submitAuthForm, useE2eBrowser, waitForPath } from '../helpers/e2e-browser';
import { E2eClient, TrpcError, useE2eStack } from '../helpers/e2e-server';
import { findLink } from '../helpers/fake-smtp-server';

const stack = useE2eStack({ mail: true });
const browser = useE2eBrowser();
const admin = { email: 'admin@e2e.test', password: 'admin-password-1234', name: 'Admin' };

describe('self-hosted signup', () => {
	it('sends the first visitor to sign up and makes them the admin of the configured project', async () => {
		const { page } = browser;
		await page.goto(stack.server.baseUrl);
		await waitForPath(page, '/signup');

		await submitAuthForm(page, admin);
		await page.waitForSelector('.prompt-input');

		const client = stack.client();
		await client.signIn(admin);
		const project = await client.query<{ path: string; userRole: string }>('project.getCurrent');
		expect(project).toMatchObject({ path: expect.stringMatching(/\/project$/), userRole: 'admin' });
	});

	it('closes email signup once the first user exists', async () => {
		const { page } = browser;
		await page.goto(`${stack.server.baseUrl}/signup`);
		await waitForPath(page, '/login');
		await page.waitForSelector('::-p-text(Sign up is disabled.)');

		const intruder = { email: 'intruder@e2e.test', password: 'intruder-password-1234', name: 'Intruder' };
		expect((await stack.client().signUp(intruder)).status).toBe(400);
		expect((await stack.client().signIn(intruder)).ok).toBe(false);
	});
});

describe('self-hosted login', () => {
	it('refuses a wrong password, then returns to the page asked for before login', async () => {
		const { page } = browser;
		await page.goto(`${stack.server.baseUrl}/settings/account`);
		await waitForPath(page, '/login');

		await submitAuthForm(page, { email: admin.email, password: 'wrong-password-1234' });
		await page.waitForSelector('::-p-text(Invalid email or password)');
		await submitAuthForm(page, { email: admin.email, password: admin.password });

		await waitForPath(page, '/settings/account');
	});

	it('signs out to the login page and keeps the app closed afterwards', async () => {
		const { page } = browser;
		await page.goto(`${stack.server.baseUrl}/login?redirect=/settings/account`);
		await submitAuthForm(page, { email: admin.email, password: admin.password });
		await waitForPath(page, '/settings/account');

		await page.locator('::-p-text(Sign out)').click();
		await waitForPath(page, '/login');
		await page.goto(stack.server.baseUrl);

		await waitForPath(page, '/login');
	});
});

describe('access', () => {
	it('refuses the API and the agent without a session', async () => {
		const anonymous = stack.client();

		const trpcError = await anonymous.query('project.getCurrent').catch((error: unknown) => error);
		const agentResponse = await anonymous.request('/api/agent', {
			method: 'POST',
			body: JSON.stringify({ message: { text: 'How many orders?' } }),
		});

		expect(trpcError).toMatchObject({ status: 401 });
		expect(agentResponse.status).toBe(401);
	});

	it("keeps a member out of another user's chat", async () => {
		const adminClient = stack.client();
		await adminClient.signIn(admin);
		const { chatId } = await adminClient.ask({ text: 'A private question' });
		const member = await addMember(adminClient, 'member@e2e.test');

		const chatError = await member.query('chat.get', { chatId }).catch((error: unknown) => error);
		const resumeResponse = await member.request(`/api/agent/${chatId}/stream`);

		expect(chatError).toBeInstanceOf(TrpcError);
		expect(chatError).toMatchObject({ status: 403 });
		expect(resumeResponse.status).toBe(404);
		expect(await adminClient.query('chat.get', { chatId })).toMatchObject({ id: chatId });
	});
});

describe('password reset', () => {
	it('sets a new password from the emailed link', async () => {
		const { page } = browser;
		const newPassword = 'new-admin-password-1234';
		await page.goto(`${stack.server.baseUrl}/login`);
		await page.locator('::-p-text(Forgot password)').click();
		await page.waitForSelector('::-p-text(Send reset link)');

		const email = stack.mail.nextEmail(admin.email, 'Reset your password');
		await submitAuthForm(page, { email: admin.email });
		await page.waitForSelector('::-p-text(Check your inbox)');
		await page.goto(findLink(await email, '/reset-password'));
		await page.waitForSelector('::-p-text(Set new password)');
		await submitAuthForm(page, { newPassword, confirmPassword: newPassword });
		await waitForPath(page, '/login');

		expect((await stack.client().signIn(admin)).ok).toBe(false);
		expect((await stack.client().signIn({ email: admin.email, password: newPassword })).ok).toBe(true);
	});
});

async function addMember(adminClient: E2eClient, email: string): Promise<E2eClient> {
	const [outcome] = await adminClient.mutate<{ status: string; password?: string }[]>('organization.addMember', {
		members: [{ email, name: 'Member' }],
	});
	expect(outcome).toMatchObject({ status: 'added', password: expect.any(String) });
	const member = stack.client();
	expect((await member.signIn({ email, password: outcome.password! })).ok).toBe(true);
	return member;
}
