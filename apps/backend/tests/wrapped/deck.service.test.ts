import '../../src/env';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getWrappedDeck, regenerateOrgWrapped, wrappedWindow } from '../../src/wrapped/deck.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'wrapped-service-org';
const ANALYST_ID = 'wrapped-service-analyst';
const VIEWER_ID = 'wrapped-service-viewer';
const NEWCOMER_ID = 'wrapped-service-newcomer';

describe('wrappedWindow', () => {
	it.each([
		['2026-12-10T09:00:00Z', '2026-12-01T00:00:00.000Z'],
		['2027-01-15T09:00:00Z', '2027-01-01T00:00:00.000Z'],
		['2028-03-02T09:00:00Z', '2027-01-01T00:00:00.000Z'],
	])('opened on %s, counts from January to %s', (now, end) => {
		const window = wrappedWindow(new Date(now));

		expect(window.start.toISOString()).toBe('2026-01-01T00:00:00.000Z');
		expect(window.end.toISOString()).toBe(end);
	});
});

describe('getWrappedDeck', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values({ id: ORG_ID, name: 'Org', slug: 'wrapped-service-org' });
		await db
			.insert(s.project)
			.values({ id: 'project', orgId: ORG_ID, name: 'Project', type: 'local', path: '/tmp' });
		await db
			.insert(s.user)
			.values([ANALYST_ID, VIEWER_ID, NEWCOMER_ID].map((id) => ({ id, name: id, email: `${id}@example.com` })));
		await db.insert(s.orgMember).values(
			[ANALYST_ID, VIEWER_ID, NEWCOMER_ID].map((userId) => ({
				orgId: ORG_ID,
				userId,
				role: 'user' as const,
			})),
		);
		await db.insert(s.chat).values(
			[ANALYST_ID, VIEWER_ID, NEWCOMER_ID].map((userId) => ({
				id: `chat-${userId}`,
				userId,
				projectId: 'project',
			})),
		);
		const questions = Array.from({ length: 10 }, (_, i) => `Show revenue in region ${i}`);
		await insertPrompts(ANALYST_ID, [...questions, 'Super, now split it by country']);
		await insertPrompts(VIEWER_ID, questions);
		await db.insert(s.chatMessage).values({
			id: 'wrapped-metric-answer',
			chatId: `chat-${ANALYST_ID}`,
			role: 'assistant',
			createdAt: new Date(Date.UTC(2026, 5, 1, 10)),
		});
		await db.insert(s.messagePart).values({
			messageId: 'wrapped-metric-answer',
			order: 0,
			type: 'tool-execute_semantic_query',
			toolName: 'execute_semantic_query',
			toolCallId: 'wrapped-metric-call',
			toolState: 'output-available',
			toolInput: { metrics: ['revenue'], group_by: ['customer__country'] },
		});
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('freezes every active member of the org on the first open, and the newly active ones once regenerated', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));

		await expect(getWrappedDeck(ORG_ID, ANALYST_ID, 'UTC')).resolves.toMatchObject({
			messages: 11,
			topPct: 50,
			data: [
				['Metrics', [['revenue', 1]]],
				['Dimensions', [['customer__country', 1]]],
			],
			nice: { score: 67, nicerThanPercent: 100, chips: [['Praise', 1]] },
			partner: { name: VIEWER_ID, tables: 0, topTable: null },
		});
		await insertPrompts(NEWCOMER_ID, ['Hello, show my orders']);
		await insertPrompts(VIEWER_ID, ['Merci', 'Tusen takk']);

		await expect(getWrappedDeck(ORG_ID, VIEWER_ID, 'UTC')).resolves.toMatchObject({
			messages: 10,
			nice: { score: 60, verdict: 'Neutral', nicerThanPercent: 0 },
		});
		await expect(getWrappedDeck(ORG_ID, NEWCOMER_ID, 'UTC')).resolves.toBeNull();

		await regenerateOrgWrapped(ORG_ID, 'UTC');

		await expect(getWrappedDeck(ORG_ID, NEWCOMER_ID, 'UTC')).resolves.toMatchObject({ messages: 1 });
		await expect(getWrappedDeck(ORG_ID, VIEWER_ID, 'UTC')).resolves.toMatchObject({ messages: 12 });
	});
});

let promptCount = 0;

async function insertPrompts(userId: string, texts: string[]) {
	const prompts = texts.map(() => ({
		id: `wrapped-service-prompt-${++promptCount}`,
		chatId: `chat-${userId}`,
		role: 'user' as const,
		source: 'web' as const,
		createdAt: new Date(Date.UTC(2026, 5, 1, 9, promptCount)),
	}));
	await db.insert(s.chatMessage).values(prompts);
	await db
		.insert(s.messagePart)
		.values(prompts.map(({ id }, i) => ({ messageId: id, order: 0, type: 'text' as const, text: texts[i] })));
}
