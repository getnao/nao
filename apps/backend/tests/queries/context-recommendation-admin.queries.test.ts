import { eq, inArray } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(() => {
	process.env.MODE = 'test';
	process.env.NAO_MODE = 'self-hosted';
});

import '../../src/env';

import { db } from '../../src/db/db';
import {
	chat,
	chatMessage,
	contextRecommendationRun,
	organization,
	orgMember,
	project,
	projectMember,
	user,
} from '../../src/db/sqlite-schema';
import {
	getAnalysisPeriod,
	getFirstProjectAdminUserId,
	hasActiveDays,
	hasNewUserTurn,
	tryCreateRun,
} from '../../src/queries/context-recommendation.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_IDS = ['cra-direct', 'cra-inherited', 'cra-solo'];
const USER_IDS = ['cra-project-admin', 'cra-org-admin', 'cra-demoted-org-admin'];
const PROJECT_ID = PROJECT_IDS[0];
const START = new Date('2026-12-01T03:00:00Z');
const END = new Date('2026-12-08T03:00:00Z');

async function cleanup() {
	await db.delete(projectMember).where(inArray(projectMember.projectId, PROJECT_IDS));
	await db.delete(orgMember).where(eq(orgMember.orgId, 'cra-org'));
	await db.delete(project).where(inArray(project.id, PROJECT_IDS));
	await db.delete(organization).where(eq(organization.id, 'cra-org'));
	await db.delete(user).where(inArray(user.id, USER_IDS));
}

describe('context recommendation queries', () => {
	beforeEach(async () => {
		await cleanup();
		await db.insert(organization).values({ id: 'cra-org', name: 'CRA', slug: 'cra-org' });
		await db.insert(project).values([
			{ id: 'cra-direct', orgId: 'cra-org', name: 'CRA Direct', type: 'local', path: '/tmp/cra-direct' },
			{ id: 'cra-inherited', orgId: 'cra-org', name: 'CRA Inherited', type: 'local', path: '/tmp/cra-inherited' },
			{ id: 'cra-solo', orgId: null, name: 'CRA Solo', type: 'local', path: '/tmp/cra-solo' },
		]);
		for (const userId of USER_IDS) {
			db.$client
				.prepare('insert into user (id, name, email) values (?, ?, ?)')
				.run(userId, userId, `${userId}@example.com`);
		}
		await db.insert(orgMember).values([
			{ orgId: 'cra-org', userId: 'cra-demoted-org-admin', role: 'admin', createdAt: new Date('2026-01-01') },
			{ orgId: 'cra-org', userId: 'cra-org-admin', role: 'admin', createdAt: new Date('2026-02-01') },
		]);
		await db.insert(projectMember).values([
			{ projectId: 'cra-direct', userId: 'cra-project-admin', role: 'admin' },
			{ projectId: 'cra-inherited', userId: 'cra-demoted-org-admin', role: 'viewer' },
		]);
	});

	afterEach(async () => {
		await cleanup();
	});

	afterAll(() => {
		db.$client.close();
	});

	it('prefers a direct project admin over org admins', async () => {
		await expect(getFirstProjectAdminUserId('cra-direct')).resolves.toBe('cra-project-admin');
	});

	it('falls back to an org admin without an explicit project role', async () => {
		await expect(getFirstProjectAdminUserId('cra-inherited')).resolves.toBe('cra-org-admin');
	});

	it('throws when neither the project nor its org has an admin', async () => {
		await expect(getFirstProjectAdminUserId('cra-solo')).rejects.toThrow('No admin found for project cra-solo');
	});

	it('lets only one of a concurrent manual and scheduled run claim the same project', async () => {
		const runs = await Promise.all([
			tryCreateRun({ projectId: PROJECT_ID, trigger: 'manual' }),
			tryCreateRun({ projectId: PROJECT_ID, trigger: 'schedule' }),
		]);
		expect(runs.filter(Boolean)).toHaveLength(1);

		await db
			.update(contextRecommendationRun)
			.set({ startedAt: new Date(Date.now() - 11 * 60_000) })
			.where(eq(contextRecommendationRun.projectId, PROJECT_ID));
		await expect(tryCreateRun({ projectId: PROJECT_ID, trigger: 'manual' })).resolves.toMatchObject({
			projectId: PROJECT_ID,
			status: 'running',
		});
	});

	it.each(['web', 'mcp'] as const)('counts distinct UTC days in the same %s chat', async (source) => {
		await db.insert(chat).values({ id: 'ongoing', projectId: PROJECT_ID, userId: USER_IDS[0] });
		await db.insert(chatMessage).values([
			{ chatId: 'ongoing', role: 'user', source, createdAt: new Date('2026-12-01T23:59:00Z') },
			{ chatId: 'ongoing', role: 'user', source, createdAt: new Date('2026-12-02T00:01:00Z') },
			{ chatId: 'ongoing', role: 'user', source, createdAt: new Date('2026-12-02T14:00:00Z') },
			{ chatId: 'ongoing', role: 'user', source, createdAt: new Date('2026-12-03'), isForked: true },
			{ chatId: 'ongoing', role: 'user', source: 'contextRecommendations', createdAt: new Date('2026-12-04') },
		]);
		await expect(hasActiveDays(PROJECT_ID, START, END, 3)).resolves.toBe(false);

		await db.insert(chatMessage).values({
			chatId: 'ongoing',
			role: 'user',
			source,
			createdAt: new Date('2026-12-06'),
		});
		await expect(hasActiveDays(PROJECT_ID, START, END, 3)).resolves.toBe(true);
	});

	it('counts follow-ups in an existing chat but not edits to a turn from before the window', async () => {
		await db.insert(chat).values([
			{ id: 'ongoing', projectId: PROJECT_ID, userId: USER_IDS[0] },
			{ id: 'background', projectId: PROJECT_ID, userId: USER_IDS[0] },
			{ id: 'deleted', projectId: PROJECT_ID, userId: USER_IDS[0], deletedAt: END },
			{ id: 'elsewhere', projectId: PROJECT_IDS[1], userId: USER_IDS[0] },
			{ id: 'new', projectId: PROJECT_ID, userId: USER_IDS[0] },
		]);
		await db.insert(chatMessage).values([
			{
				id: 'original',
				versionGroupId: 'original',
				chatId: 'ongoing',
				role: 'user',
				source: 'mcp',
				createdAt: new Date('2026-11-30'),
				supersededAt: START,
			},
			{ chatId: 'ongoing', role: 'user', source: 'web', createdAt: START, versionGroupId: 'original' },
			{ chatId: 'background', role: 'user', source: 'automation', createdAt: START },
			{ chatId: 'deleted', role: 'user', source: 'web', createdAt: START },
			{ chatId: 'elsewhere', role: 'user', source: 'web', createdAt: START },
			{ chatId: 'new', role: 'user', source: 'web', createdAt: END },
		]);
		await expect(hasNewUserTurn(PROJECT_ID, START, END)).resolves.toBe(false);

		await db.insert(chatMessage).values({ chatId: 'ongoing', role: 'user', source: 'mcp', createdAt: START });
		await expect(hasNewUserTurn(PROJECT_ID, START, END)).resolves.toBe(true);
	});

	it('uses the last successful run’s window, with a completion-time fallback for older runs', async () => {
		await db.insert(contextRecommendationRun).values({
			projectId: PROJECT_ID,
			status: 'failed',
			windowEnd: END,
			completedAt: END,
		});
		await expect(getAnalysisPeriod(PROJECT_ID, END)).resolves.toEqual({
			start: new Date('2026-09-09T03:00:00Z'),
			end: END,
			isFirstRun: true,
		});

		const completedAt = new Date('2026-12-01T03:05:00Z');
		const [completed] = await db
			.insert(contextRecommendationRun)
			.values({ projectId: PROJECT_ID, trigger: 'manual', status: 'completed', completedAt })
			.returning({ id: contextRecommendationRun.id });
		await expect(getAnalysisPeriod(PROJECT_ID, END)).resolves.toEqual({
			start: completedAt,
			end: END,
			isFirstRun: false,
		});

		await db
			.update(contextRecommendationRun)
			.set({ windowEnd: START })
			.where(eq(contextRecommendationRun.id, completed.id));
		await expect(getAnalysisPeriod(PROJECT_ID, END)).resolves.toEqual({
			start: START,
			end: END,
			isFirstRun: false,
		});
	});
});
