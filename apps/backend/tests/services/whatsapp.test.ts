import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { regenerateMessagingProviderCode } from '../../src/queries/user.queries';

const mocks = vi.hoisted(() => ({ createAgent: vi.fn() }));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/services/agent', () => ({ agentService: { create: mocks.createAgent } }));
vi.mock('../../src/services/cloud-billing-access.service', () => ({ assertProjectCloudBillingAccess: vi.fn() }));

import { whatsappService } from '../../src/services/whatsapp';

const PROJECT_ID = 'whatsapp-project';
const VICTIM_ID = 'whatsapp-victim';
const VICTIM_PHONE = 'victim-phone';
const ATTACKER_PHONE = 'attacker-phone';

type WhatsappServiceInternals = {
	_projectId: string;
	_redirectUrl: string;
	_handleIncomingMessage: (
		thread: { id: string; post: (text: string) => Promise<void> },
		message: { id: string; text: string; author: { userId: string }; attachments: unknown[] },
	) => Promise<void>;
};

const service = whatsappService as unknown as WhatsappServiceInternals;

describe('WhatsApp account linking', () => {
	beforeEach(async () => {
		vi.stubGlobal(
			'fetch',
			vi.fn(async () => ({ ok: true })),
		);
		mocks.createAgent.mockReset().mockRejectedValue(new Error('no model in this test'));
		service._projectId = PROJECT_ID;
		service._redirectUrl = 'https://nao.example/';
		await db.insert(s.user).values({ id: VICTIM_ID, name: 'Victim', email: 'victim@example.com' });
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'WhatsApp', type: 'local', path: '/tmp/whatsapp' });
		await db.insert(s.projectMember).values({ projectId: PROJECT_ID, userId: VICTIM_ID, role: 'admin' });
	});

	afterEach(async () => {
		vi.useRealTimers();
		vi.unstubAllGlobals();
		await db.delete(s.project).where(eq(s.project.id, PROJECT_ID));
		await db.delete(s.user).where(eq(s.user.id, VICTIM_ID));
	});

	it('runs the agent as the user who sends the code shown in their settings', async () => {
		const code = await regenerateMessagingProviderCode(VICTIM_ID);

		await send(VICTIM_PHONE, `/login ${code}`);
		await send(VICTIM_PHONE, 'What is our revenue?');

		expect(agentUserIds()).toEqual([VICTIM_ID]);
	});

	it('does not let someone holding a copy of the user row act as that user', async () => {
		await regenerateMessagingProviderCode(VICTIM_ID);
		const [leakedUser] = await db.select().from(s.user).where(eq(s.user.id, VICTIM_ID));

		for (const value of Object.values(leakedUser).filter((column) => typeof column === 'string')) {
			await send(ATTACKER_PHONE, `/login ${value}`);
		}
		await send(ATTACKER_PHONE, 'What is our revenue?');

		expect(agentUserIds()).toEqual([]);
	});

	it('refuses a code that was already used', async () => {
		const code = await regenerateMessagingProviderCode(VICTIM_ID);
		await send(VICTIM_PHONE, `/login ${code}`);
		await db.delete(s.projectWhatsappLink);

		await send(ATTACKER_PHONE, `/login ${code}`);
		await send(ATTACKER_PHONE, 'What is our revenue?');

		expect(agentUserIds()).toEqual([]);
	});

	it.each([
		{ minutes: 9, users: [VICTIM_ID] },
		{ minutes: 11, users: [] },
	])('accepts a code for ten minutes: after $minutes minutes', async ({ minutes, users }) => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const code = await regenerateMessagingProviderCode(VICTIM_ID);
		vi.setSystemTime(Date.now() + minutes * 60_000);

		await send(VICTIM_PHONE, `/login ${code}`);
		await send(VICTIM_PHONE, 'What is our revenue?');

		expect(agentUserIds()).toEqual(users);
	});
});

async function send(phone: string, text: string): Promise<void> {
	await service._handleIncomingMessage(
		{ id: `thread-${phone}`, post: async () => {} },
		{ id: `message-${phone}`, text, author: { userId: phone }, attachments: [] },
	);
}

function agentUserIds(): string[] {
	return mocks.createAgent.mock.calls.map(([chat]) => chat.userId);
}
