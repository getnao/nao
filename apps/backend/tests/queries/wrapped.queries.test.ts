import '../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getUserPromptTexts, listOrgPromptSenders } from '../../src/queries/wrapped.queries';
import type { MessageSource } from '../../src/types/chat';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'wrapped-org';
const OTHER_ORG_ID = 'wrapped-other-org';
const CHAT_OWNER_ID = 'wrapped-owner';
const SENDER_ID = 'wrapped-sender';
const WINDOW = { start: new Date(Date.UTC(2026, 0, 1)), end: new Date(Date.UTC(2027, 0, 1)) };
const IN_WINDOW = new Date(Date.UTC(2026, 5, 1));

let messageCount = 0;

describe('wrapped prompt queries', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values([
			{ id: ORG_ID, name: 'Wrapped Org', slug: 'wrapped-org' },
			{ id: OTHER_ORG_ID, name: 'Other Org', slug: 'other-org' },
		]);
		await db.insert(s.project).values([
			{ id: 'wrapped-project', orgId: ORG_ID, name: 'Project', type: 'local', path: '/tmp/a' },
			{ id: 'wrapped-other-project', orgId: OTHER_ORG_ID, name: 'Other', type: 'local', path: '/tmp/b' },
		]);
		await db.insert(s.user).values([
			{ id: CHAT_OWNER_ID, name: 'Owner', email: 'owner@example.com' },
			{ id: SENDER_ID, name: 'Sender', email: 'sender@example.com' },
		]);
		await db.insert(s.chat).values([
			{ id: 'chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-project' },
			{ id: 'deleted-chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-project', deletedAt: IN_WINDOW },
			{ id: 'other-org-chat', userId: CHAT_OWNER_ID, projectId: 'wrapped-other-project' },
		]);

		await insertPrompt({ parts: ['first part', 'second part'] });
		await insertPrompt({ parts: ['typed in slack'], source: 'slack' });
		await insertPrompt({ parts: ['sent in a shared chat'], senderUserId: SENDER_ID });
		await insertPrompt({ parts: ['written by an automation'], source: 'automation' });
		await insertPrompt({ parts: ['edited away'], supersededAt: IN_WINDOW });
		await insertPrompt({ parts: ['in a deleted chat'], chatId: 'deleted-chat' });
		await insertPrompt({ parts: ['in another org'], chatId: 'other-org-chat' });
		await insertPrompt({ parts: ['sent last year'], createdAt: new Date(Date.UTC(2025, 11, 31)) });
		await insertPrompt({ parts: ['answer of the agent'], role: 'assistant' });
	});

	it('lists the senders of human prompts in the org', async () => {
		expect((await listOrgPromptSenders(ORG_ID, WINDOW)).sort()).toEqual([CHAT_OWNER_ID, SENDER_ID].sort());
	});

	it.each([
		[CHAT_OWNER_ID, ['first part\nsecond part', 'typed in slack']],
		[SENDER_ID, ['sent in a shared chat']],
	])('returns only the human prompts of %s in the org and year', async (userId, expected) => {
		expect(await getUserPromptTexts(ORG_ID, userId, WINDOW)).toEqual(expected);
	});
});

async function insertPrompt(prompt: {
	parts: string[];
	chatId?: string;
	senderUserId?: string;
	source?: MessageSource;
	role?: 'user' | 'assistant';
	supersededAt?: Date;
	createdAt?: Date;
}) {
	messageCount += 1;
	const messageId = `message-${messageCount}`;
	await db.insert(s.chatMessage).values({
		id: messageId,
		chatId: prompt.chatId ?? 'chat',
		senderUserId: prompt.senderUserId,
		role: prompt.role ?? 'user',
		source: prompt.source ?? 'web',
		supersededAt: prompt.supersededAt,
		createdAt: prompt.createdAt ?? new Date(IN_WINDOW.getTime() + messageCount),
	});
	await db
		.insert(s.messagePart)
		.values(prompt.parts.map((text, order) => ({ messageId, order, type: 'text' as const, text })));
}
