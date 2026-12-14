import '../../src/env';

import { eq } from 'drizzle-orm';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	failInterruptedProjectSyncActivities,
	failStaleActivities,
	getActivityStatus,
	getLatestCompletedProjectSync,
	getLatestStoryRefreshFailure,
	getLatestUserProjectSync,
	listContextPullActivities,
	PROJECT_SYNC_LEASE_KEY_PREFIX,
	requestProjectSyncCancellation,
	startProjectSyncActivity,
	updateProjectSyncLogs,
} from '../../src/queries/activity.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_ID = 'activity-project';
const USER_ID = 'activity-user';
const STORY_ID = 'activity-story';

describe('context pull activity queries', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: USER_ID, name: 'Activity User', email: 'activity@example.com' });
		await db
			.insert(s.project)
			.values({ id: PROJECT_ID, name: 'Activity Project', type: 'local', path: '/tmp/activity-project' });
	});

	beforeEach(async () => {
		await db.delete(s.activity);
	});

	afterAll(() => {
		db.$client.close();
	});

	it('fails stale runs and returns only the latest bounded history', async () => {
		const now = Date.now();
		await db.insert(s.activity).values({
			id: 'stale',
			projectId: PROJECT_ID,
			userId: USER_ID,
			type: 'context.pulled',
			trigger: 'manual',
			status: 'running',
			startedAt: new Date(now - 31 * 60 * 1_000),
		});
		await db.insert(s.activity).values(
			Array.from({ length: 101 }, (_, index) => ({
				id: `recent-${index}`,
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'context.pulled' as const,
				trigger: 'manual' as const,
				status: 'completed' as const,
				startedAt: new Date(now + index),
				completedAt: new Date(now + index),
			})),
		);

		const history = await listContextPullActivities(PROJECT_ID);
		const [stale] = await db.select().from(s.activity).where(eq(s.activity.id, 'stale'));

		expect(history).toHaveLength(100);
		expect(history.map(({ id }) => id)).toEqual(Array.from({ length: 100 }, (_, index) => `recent-${100 - index}`));
		expect(stale).toMatchObject({
			status: 'failed',
			errorMessage: 'Activity did not finish before the timeout.',
		});
		expect(stale.completedAt).toBeInstanceOf(Date);
	});

	it("returns the project's newest completed sync with who ran it", async () => {
		await db.insert(s.project).values({ id: 'other-project', name: 'Other', type: 'local', path: '/tmp/other' });
		const at = (hour: number) => new Date(Date.UTC(2026, 9, 30, hour));
		const sync = (
			id: string,
			status: 'completed' | 'failed' | 'running',
			hour: number,
			projectId = PROJECT_ID,
		) => ({
			id,
			projectId,
			userId: USER_ID,
			type: 'project.synced' as const,
			status,
			startedAt: at(hour),
			completedAt: status === 'running' ? null : at(hour),
		});
		await db
			.insert(s.activity)
			.values([
				sync('older', 'completed', 9),
				sync('newest', 'completed', 10),
				sync('failed-later', 'failed', 11),
				sync('running-later', 'running', 12),
				sync('other-project-later', 'completed', 13, 'other-project'),
			]);

		await expect(getLatestCompletedProjectSync(PROJECT_ID)).resolves.toEqual({
			completedAt: at(10),
			actorName: 'Activity User',
		});
		await expect(getLatestCompletedProjectSync('project-without-syncs')).resolves.toBeNull();
	});

	it('fails only the project syncs whose server stopped renewing their lease', async () => {
		const longAgo = new Date(Date.now() - 2 * 60 * 60 * 1_000);
		const runningSync = (id: string, startedAt = longAgo) => ({
			id,
			projectId: PROJECT_ID,
			userId: USER_ID,
			type: 'project.synced' as const,
			status: 'running' as const,
			startedAt,
		});
		await db.insert(s.activity).values([
			runningSync('leased-sync'),
			runningSync('expired-sync'),
			runningSync('abandoned-sync'),
			runningSync('just-started-sync', new Date()),
			{
				id: 'running-pull',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'context.pulled',
				status: 'running',
			},
		]);
		await db.delete(s.keyedLock);
		await db.insert(s.keyedLock).values([
			{
				key: `${PROJECT_SYNC_LEASE_KEY_PREFIX}leased-sync`,
				owner: 'other-server',
				expiresAt: new Date(Date.now() + 60_000),
			},
			{
				key: `${PROJECT_SYNC_LEASE_KEY_PREFIX}expired-sync`,
				owner: 'dead-server',
				expiresAt: new Date(Date.now() - 60_000),
			},
		]);

		await failInterruptedProjectSyncActivities();

		expect(await getStatus('leased-sync')).toBe('running');
		expect(await getStatus('just-started-sync')).toBe('running');
		expect(await getStatus('running-pull')).toBe('running');
		const [expired] = await db.select().from(s.activity).where(eq(s.activity.id, 'expired-sync'));
		expect(expired).toMatchObject({ status: 'failed', errorMessage: 'The server running this sync stopped.' });
		expect(await getStatus('abandoned-sync')).toBe('failed');
	});

	it('clears abandoned syncs when failing stale activities', async () => {
		await db.delete(s.keyedLock);
		await db.insert(s.activity).values({
			id: 'abandoned-sync',
			projectId: PROJECT_ID,
			userId: USER_ID,
			type: 'project.synced',
			status: 'running',
			startedAt: new Date(Date.now() - 60 * 60 * 1_000),
		});

		await failStaleActivities();

		expect(await getStatus('abandoned-sync')).toBe('failed');
	});

	it("returns the user's newest sync in the project, whatever its status", async () => {
		await db.insert(s.user).values({ id: 'other-user', name: 'Other', email: 'other@example.com' });
		const sync = (id: string, userId: string, minutesAgo: number) => ({
			id,
			projectId: PROJECT_ID,
			userId,
			type: 'project.synced' as const,
			status: 'failed' as const,
			startedAt: new Date(Date.now() - minutesAgo * 60_000),
		});
		await db
			.insert(s.activity)
			.values([
				sync('older', USER_ID, 10),
				sync('newest', USER_ID, 5),
				sync('other-user-later', 'other-user', 1),
			]);

		await expect(getLatestUserProjectSync(PROJECT_ID, USER_ID)).resolves.toMatchObject({ id: 'newest' });
		await expect(getLatestUserProjectSync(PROJECT_ID, 'nobody')).resolves.toBeNull();
	});

	it('shares running project sync logs without changing completed runs', async () => {
		const activity = await startProjectSyncActivity(PROJECT_ID, USER_ID);

		expect(activity.payload).toEqual({ logs: '' });
		await updateProjectSyncLogs(activity.id, 'Syncing repositories\n');
		await expect(getLatestUserProjectSync(PROJECT_ID, USER_ID)).resolves.toMatchObject({
			payload: { logs: 'Syncing repositories\n' },
		});

		await requestProjectSyncCancellation(activity.id);
		await updateProjectSyncLogs(activity.id, 'late output\n');

		await expect(getLatestUserProjectSync(PROJECT_ID, USER_ID)).resolves.toMatchObject({
			payload: { logs: 'Syncing repositories\n' },
		});
	});

	it('stops reporting a failed refresh once a newer story version is saved', async () => {
		await seedStory();
		const failedAt = new Date(Date.now() - 60_000);
		await db.insert(s.activity).values({
			projectId: PROJECT_ID,
			userId: USER_ID,
			storyId: STORY_ID,
			type: 'story.refreshed',
			status: 'failed',
			errorMessage: 'column "amount" not found',
			startedAt: failedAt,
			completedAt: failedAt,
		});
		await saveStoryVersion(1, new Date(failedAt.getTime() - 60_000));

		await expect(getLatestStoryRefreshFailure(STORY_ID)).resolves.toMatchObject({
			errorMessage: 'column "amount" not found',
		});
		await saveStoryVersion(2, new Date());
		await expect(getLatestStoryRefreshFailure(STORY_ID)).resolves.toBeNull();
	});

	it('records cancellation only while a project sync is running', async () => {
		await db.insert(s.activity).values([
			{
				id: 'running-sync',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'project.synced',
				status: 'running',
			},
			{
				id: 'completed-sync',
				projectId: PROJECT_ID,
				userId: USER_ID,
				type: 'project.synced',
				status: 'completed',
			},
		]);

		await expect(requestProjectSyncCancellation('running-sync')).resolves.toBe(true);
		await expect(requestProjectSyncCancellation('completed-sync')).resolves.toBe(false);
		await expect(getActivityStatus('running-sync')).resolves.toBe('cancelled');
		await expect(getActivityStatus('completed-sync')).resolves.toBe('completed');
		await expect(getActivityStatus('missing-sync')).resolves.toBeNull();
	});
});

async function seedStory() {
	await db.delete(s.storyVersion);
	await db.delete(s.story);
	await db.insert(s.story).values({
		id: STORY_ID,
		projectId: PROJECT_ID,
		userId: USER_ID,
		slug: 'revenue',
		title: 'Revenue',
	});
}

async function saveStoryVersion(version: number, createdAt: Date) {
	await db.insert(s.storyVersion).values({
		storyId: STORY_ID,
		version,
		code: '# Revenue',
		action: 'create',
		source: 'assistant',
		createdAt,
	});
}

async function getStatus(activityId: string) {
	const [activity] = await db.select().from(s.activity).where(eq(s.activity.id, activityId));
	return activity.status;
}
