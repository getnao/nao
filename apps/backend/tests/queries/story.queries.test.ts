import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/db/db';
import { project, scheduledJob, story, user } from '../../src/db/sqlite-schema';
import { recordStoryAutoFixAttempt } from '../../src/queries/story.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const userId = 'story-queries-user';
const projectId = 'story-queries-project';
const storyId = 'story-queries-story';
const FIX_JOB_NAME = 'story.auto_fix';

async function cleanup() {
	await db.delete(scheduledJob).where(eq(scheduledJob.name, FIX_JOB_NAME));
	await db.delete(story).where(eq(story.id, storyId));
	await db.delete(project).where(eq(project.id, projectId));
	await db.delete(user).where(eq(user.id, userId));
}

describe('story queries', () => {
	beforeEach(async () => {
		await cleanup();
		await db.insert(user).values({ id: userId, name: 'Story Owner', email: 'story-queries@example.com' });
		await db.insert(project).values({ id: projectId, name: 'Story Queries', type: 'local', path: '/tmp/story' });
		await db.insert(story).values({
			id: storyId,
			projectId,
			userId,
			slug: 'revenue',
			title: 'Revenue',
			isLive: true,
			autoFixRefreshFailures: true,
		});
	});

	afterEach(cleanup);

	afterAll(() => {
		db.$client.close();
	});

	it.each([
		['saves the auto-fix attempt with its job', FIX_JOB_NAME, true],
		['keeps the attempt unspent when its job cannot be saved', null, false],
	])('%s', async (_case, jobName, isSaved) => {
		const attemptedAt = new Date('2026-12-14T10:00:00.123Z');
		const attempt = recordStoryAutoFixAttempt(storyId, attemptedAt, {
			name: jobName as string,
			payload: { storyId },
			maxAttempts: 1,
		});

		await (isSaved ? expect(attempt).resolves.toBeUndefined() : expect(attempt).rejects.toThrow());
		const [stored] = await db.select().from(story).where(eq(story.id, storyId));
		const jobs = await db.select().from(scheduledJob).where(eq(scheduledJob.name, FIX_JOB_NAME));
		expect(stored.autoFixAttemptedAt?.getTime()).toBe(isSaved ? attemptedAt.getTime() : undefined);
		expect(jobs).toHaveLength(isSaved ? 1 : 0);
	});

	it.each([
		['two failures in the same streak', { isLive: true }, 1],
		['auto-fix is off', { autoFixRefreshFailures: false }, 0],
		['the story is not live', { isLive: false }, 0],
		['the story is archived', { archivedAt: new Date() }, 0],
	] as const)('queues at most one repair: %s', async (_label, settings, expected) => {
		await db.update(story).set(settings).where(eq(story.id, storyId)).execute();
		const fixJob = { name: FIX_JOB_NAME, payload: { storyId }, maxAttempts: 1 };

		await Promise.all([
			recordStoryAutoFixAttempt(storyId, new Date(), fixJob),
			recordStoryAutoFixAttempt(storyId, new Date(), fixJob),
		]);

		const jobs = await db.select().from(scheduledJob).where(eq(scheduledJob.name, FIX_JOB_NAME));
		expect(jobs).toHaveLength(expected);
	});
});
