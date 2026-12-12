import '../../src/env';

import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getWrappedDeck, wrappedWindow } from '../../src/services/wrapped-deck.service';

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
		await db.insert(s.chat).values(
			[ANALYST_ID, VIEWER_ID, NEWCOMER_ID].map((userId) => ({
				id: `chat-${userId}`,
				userId,
				projectId: 'project',
			})),
		);
		await insertPrompts(ANALYST_ID, 3);
		await insertPrompts(VIEWER_ID, 1);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('freezes every active member of the org on the first open, and none who becomes active after', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		vi.setSystemTime(new Date('2026-12-10T09:00:00Z'));

		await expect(getWrappedDeck(ORG_ID, ANALYST_ID, 'UTC')).resolves.toMatchObject({ messages: 3, topPct: 50 });
		await insertPrompts(NEWCOMER_ID, 5);
		await insertPrompts(VIEWER_ID, 4);

		await expect(getWrappedDeck(ORG_ID, VIEWER_ID, 'UTC')).resolves.toMatchObject({ messages: 1 });
		await expect(getWrappedDeck(ORG_ID, NEWCOMER_ID, 'UTC')).resolves.toBeNull();
	});
});

let promptCount = 0;

async function insertPrompts(userId: string, count: number) {
	await db.insert(s.chatMessage).values(
		Array.from({ length: count }, () => ({
			id: `wrapped-service-prompt-${++promptCount}`,
			chatId: `chat-${userId}`,
			role: 'user' as const,
			source: 'web' as const,
			createdAt: new Date(Date.UTC(2026, 5, 1, 9, promptCount)),
		})),
	);
}
