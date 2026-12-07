import { describe, expect, it } from 'vitest';

import { E2eClient, TrpcError, useE2eStack } from '../helpers/e2e-server';

const stack = useE2eStack();
const admin = { email: 'admin@e2e.test', password: 'admin-password-1234', name: 'Admin' };

describe('self-hosted signup', () => {
	it('makes the first user the admin of the configured project', async () => {
		const client = stack.client();
		expect((await client.signUp(admin)).status).toBe(200);

		const project = await client.query<{ path: string; userRole: string }>('project.getCurrent');

		expect(project).toMatchObject({ path: expect.stringMatching(/\/project$/), userRole: 'admin' });
	});

	it('closes email signup once the first user exists', async () => {
		const response = await stack
			.client()
			.signUp({ email: 'intruder@e2e.test', password: 'intruder-password-1234', name: 'Intruder' });

		expect(response.status).not.toBe(200);
		expect(
			(await stack.client().signIn({ email: 'intruder@e2e.test', password: 'intruder-password-1234' })).ok,
		).toBe(false);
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

async function addMember(adminClient: E2eClient, email: string): Promise<E2eClient> {
	const [outcome] = await adminClient.mutate<{ status: string; password?: string }[]>('organization.addMember', {
		members: [{ email, name: 'Member' }],
	});
	expect(outcome).toMatchObject({ status: 'added', password: expect.any(String) });
	const member = stack.client();
	expect((await member.signIn({ email, password: outcome.password! })).ok).toBe(true);
	return member;
}
