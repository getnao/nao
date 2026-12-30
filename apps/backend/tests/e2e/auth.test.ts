import { describe, expect, it } from 'vitest';

import { submitAuthForm, useE2eBrowser, waitForPath } from '../helpers/e2e-browser';
import { readDatabase, TrpcError, useE2eStack } from '../helpers/e2e-server';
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
		const { client: member } = await adminClient.addMember('member@e2e.test');

		const chatError = await member.query('chat.get', { chatId }).catch((error: unknown) => error);
		const resumeResponse = await member.request(`/api/agent/${chatId}/stream`);

		expect(chatError).toBeInstanceOf(TrpcError);
		expect(chatError).toMatchObject({ status: 403 });
		expect(resumeResponse.status).toBe(404);
		expect(await adminClient.query('chat.get', { chatId })).toMatchObject({ id: chatId });
	});
});

describe('bearer tokens', () => {
	it('refuses the session tokens of a leaked database', async () => {
		await stack.client().signIn(admin);
		const sessions = await readDatabase<{ token: string }>(stack.server.databaseUrl, 'select token from session');

		expect(sessions.length).toBeGreaterThan(0);
		for (const { token } of sessions) {
			expect(await bearerStatus(token)).toBe(401);
		}
	});

	it('accepts the token shown in the MCP settings until it is rotated', async () => {
		const client = stack.client();
		await client.signIn(admin);
		const { token } = await client.query<{ token: string }>('mcpEndpoint.getBearerToken');
		expect(await bearerStatus(token)).toBe(200);

		const rotation = await client.request('/api/auth/rotate-session', { method: 'POST', body: '{}' });
		const rotated = (await rotation.json()) as { token: string };

		expect(await bearerStatus(rotated.token)).toBe(200);
		expect(await bearerStatus(token)).toBe(401);
	});

	it('signs the CLI in once per code approved in the browser', async () => {
		const client = stack.client();
		await client.signIn(admin);
		const approval = await client.request('/api/cli-auth/authorize', { method: 'POST', body: '{}' });
		const body = JSON.stringify(await approval.json());

		const exchange = await stack.client().request('/api/cli-auth/token', { method: 'POST', body });
		const { token } = (await exchange.json()) as { token: string };
		const replay = await stack.client().request('/api/cli-auth/token', { method: 'POST', body });

		expect(await bearerStatus(token)).toBe(200);
		expect(replay.status).toBe(400);
	});

	it('lets an admin create an MCP OAuth client', async () => {
		const client = stack.client();
		await client.signIn(admin);

		const created = await client.mutate('mcpOAuthClients.create', {
			name: 'e2e',
			redirectUris: ['https://client.e2e.test/callback'],
		});

		expect(created).toMatchObject({ clientId: expect.any(String), clientSecret: expect.any(String) });
	});

	async function bearerStatus(token: string): Promise<number> {
		const response = await stack.client().request('/api/trpc/project.getCurrent', {
			headers: { authorization: `Bearer ${token}` },
		});
		return response.status;
	}
});

describe('password reset', () => {
	it('does not leave a usable reset token in the database', async () => {
		const email = stack.mail.nextEmail(admin.email, 'Reset your password');
		await stack.client().request('/api/auth/request-password-reset', {
			method: 'POST',
			body: JSON.stringify({ email: admin.email, redirectTo: '/reset-password' }),
		});
		await email;
		const verifications = await readDatabase<{ identifier: string }>(
			stack.server.databaseUrl,
			'select identifier from verification',
		);

		expect(verifications.length).toBeGreaterThan(0);
		for (const { identifier } of verifications) {
			const reset = await stack.client().request('/api/auth/reset-password', {
				method: 'POST',
				body: JSON.stringify({ token: identifier.replace('reset-password:', ''), newPassword: 'stolen-1234' }),
			});
			expect(reset.status).toBe(400);
		}
	});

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
