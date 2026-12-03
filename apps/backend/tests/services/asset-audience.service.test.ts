import '../../src/env';

import type { AnalyticsEventMetadata } from '@nao/shared/types';
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getAssetAudience } from '../../src/services/asset-audience.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const NOW = new Date('2026-11-30T10:00:00Z');
const HOUR_MS = 60 * 60_000;
const PROJECT_ID = 'audience-project';
const MARC_ID = 'audience-marc';
const JULIE_ID = 'audience-julie';
const CHAT_ID = 'audience-chat';
const STORY_ID = 'audience-story';
const OTHER_STORY_ID = 'audience-other-story';

describe('getAssetAudience', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: MARC_ID, name: 'Marc Dubois', email: 'marc@example.com' },
			{ id: JULIE_ID, name: 'Julie Roux', email: 'julie@example.com' },
		]);
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Audience', type: 'local', path: '/tmp/audience' });
		await db.insert(s.chat).values({ id: CHAT_ID, userId: MARC_ID, projectId: PROJECT_ID });
		await db.insert(s.story).values([
			{ id: STORY_ID, chatId: CHAT_ID, slug: 'orders', title: 'Orders' },
			{ id: OTHER_STORY_ID, chatId: CHAT_ID, slug: 'revenue', title: 'Revenue' },
		]);
	});

	beforeEach(async () => {
		await db.delete(s.analyticsEvent).execute();
	});

	afterAll(() => {
		db.$client.close();
	});

	it('counts the last 14 days against the 14 before, and keeps refreshes and other stories out', async () => {
		await insertStoryEvents([
			{ actor: MARC_ID, hoursAgo: 2, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 24, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 25, metadata: { type: 'page_view' } },
			{ actor: JULIE_ID, hoursAgo: 20 * 24, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 1, metadata: { type: 'refresh', trigger: 'manual' } },
			{ actor: MARC_ID, hoursAgo: 1, metadata: { type: 'page_view' }, storyId: OTHER_STORY_ID },
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view).toEqual({ current: 3, previous: 1 });
		expect(audience.days).toHaveLength(14);
		expect(audience.days.at(-1)).toBe('2026-11-30');
		expect(audience.daily.page_view).toHaveLength(14);
		expect(audience.daily.page_view.slice(-2)).toEqual([2, 1]);
		expect(audience.activity).toEqual([
			expect.objectContaining({ actorName: 'Marc Dubois', type: 'page_view', count: 1, durationMs: null }),
			expect.objectContaining({ actorName: 'Marc Dubois', type: 'page_view', count: 1, durationMs: null }),
			expect.objectContaining({ actorName: 'Marc Dubois', type: 'page_view', count: 1, durationMs: null }),
		]);
	});

	it('counts each logged-in visitor once, including someone who only left time spent', async () => {
		const eighteenMinutes = 18 * 60_000;
		await insertStoryEvents([
			{ actor: MARC_ID, hoursAgo: 2, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 3, metadata: { type: 'page_view' } },
			{
				actor: JULIE_ID,
				hoursAgo: 1,
				metadata: {
					type: 'view_duration',
					durationMs: eighteenMinutes,
					startedAt: NOW.getTime() - HOUR_MS,
				},
			},
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);
		const readers = uniqueReaderIds(audience.activity);

		expect(audience.totals.page_view.current).toBe(3);
		expect(readers).toEqual(new Set([MARC_ID, JULIE_ID]));
	});

	it('keeps a later page open after a timed visit, instead of dropping it', async () => {
		const eighteenMinutes = 18 * 60_000;
		const savedAt = new Date(NOW.getTime() - 26 * HOUR_MS);
		await insertStoryEvents([
			{
				actor: MARC_ID,
				createdAt: savedAt,
				metadata: {
					type: 'view_duration',
					durationMs: eighteenMinutes,
					startedAt: savedAt.getTime() - eighteenMinutes,
				},
			},
			{ actor: MARC_ID, hoursAgo: 2, metadata: { type: 'page_view' } },
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view.current).toBe(2);
		expect(audience.activity.filter((row) => row.type === 'page_view')).toEqual([
			expect.objectContaining({ actorName: 'Marc Dubois', durationMs: null }),
			expect.objectContaining({
				actorName: 'Marc Dubois',
				durationMs: eighteenMinutes,
				lastAt: new Date(savedAt.getTime() - eighteenMinutes),
			}),
		]);
	});

	it('counts a timed visit once when the browser clock is behind the server', async () => {
		const eighteenMinutes = 18 * 60_000;
		const openedAt = NOW.getTime() - 2 * HOUR_MS;
		await insertStoryEvents([
			{ actor: MARC_ID, createdAt: new Date(openedAt), metadata: { type: 'page_view' } },
			{
				actor: MARC_ID,
				createdAt: new Date(openedAt + eighteenMinutes),
				metadata: {
					type: 'view_duration',
					durationMs: eighteenMinutes,
					startedAt: openedAt - 2 * HOUR_MS,
				},
			},
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view.current).toBe(1);
		expect(audience.activity.filter((row) => row.type === 'page_view')).toEqual([
			expect.objectContaining({
				actorName: 'Marc Dubois',
				durationMs: eighteenMinutes,
				lastAt: new Date(openedAt),
			}),
		]);
	});

	it('keeps one visit that crosses the 14-day boundary, instead of splitting it', async () => {
		const since = new Date('2026-11-17T00:00:00Z');
		const fiveMinutes = 5 * 60_000;
		await insertStoryEvents([
			{
				actor: MARC_ID,
				createdAt: new Date(since.getTime() - 5 * 60_000),
				metadata: {
					type: 'view_duration',
					durationMs: fiveMinutes,
					startedAt: since.getTime() - 10 * 60_000,
				},
			},
			{
				actor: MARC_ID,
				createdAt: new Date(since.getTime() + 10 * 60_000),
				metadata: {
					type: 'view_duration',
					durationMs: fiveMinutes,
					startedAt: since.getTime() + 5 * 60_000,
				},
			},
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view).toEqual({ current: 0, previous: 1 });
	});

	it('lists time-spent visits instead of every page open, and keeps a long read as one moment', async () => {
		const eighteenMinutes = 18 * 60_000;
		const startedAt = NOW.getTime() - 2 * HOUR_MS;
		await insertStoryEvents([
			{ actor: MARC_ID, hoursAgo: 2, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 2.1, metadata: { type: 'page_view' } },
			{ actor: MARC_ID, hoursAgo: 2.2, metadata: { type: 'page_view' } },
			{
				actor: MARC_ID,
				hoursAgo: 1,
				metadata: {
					type: 'view_duration',
					durationMs: eighteenMinutes,
					startedAt,
				},
			},
			{
				actor: JULIE_ID,
				hoursAgo: 5,
				metadata: { type: 'page_view' },
			},
			{
				actor: JULIE_ID,
				hoursAgo: 26,
				metadata: { type: 'page_view' },
			},
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view).toEqual({ current: 3, previous: 0 });
		expect(audience.activity.filter((row) => row.type === 'page_view')).toEqual([
			expect.objectContaining({
				actorName: 'Marc Dubois',
				type: 'page_view',
				count: 1,
				durationMs: eighteenMinutes,
			}),
			expect.objectContaining({ actorName: 'Julie Roux', type: 'page_view', count: 1, durationMs: null }),
			expect.objectContaining({ actorName: 'Julie Roux', type: 'page_view', count: 1, durationMs: null }),
		]);
	});

	it('merges nearby time-spent segments into one visit and splits them after an hour', async () => {
		const tenMinutes = 10 * 60_000;
		await insertStoryEvents([
			{
				actor: MARC_ID,
				hoursAgo: 3,
				metadata: { type: 'view_duration', durationMs: tenMinutes, startedAt: NOW.getTime() - 3 * HOUR_MS },
			},
			{
				actor: MARC_ID,
				hoursAgo: 3 - 10 / 60,
				metadata: {
					type: 'view_duration',
					durationMs: tenMinutes,
					startedAt: NOW.getTime() - 3 * HOUR_MS + tenMinutes,
				},
			},
			{
				actor: MARC_ID,
				hoursAgo: 1,
				metadata: { type: 'view_duration', durationMs: tenMinutes, startedAt: NOW.getTime() - HOUR_MS },
			},
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.totals.page_view.current).toBe(2);
		expect(audience.activity).toEqual([
			expect.objectContaining({ actorName: 'Marc Dubois', durationMs: tenMinutes }),
			expect.objectContaining({ actorName: 'Marc Dubois', durationMs: 2 * tenMinutes }),
		]);
	});

	it("keeps each person's latest vote and favorite, newest activity first", async () => {
		await insertStoryEvents([
			{ actor: JULIE_ID, hoursAgo: 72, metadata: { type: 'feedback', vote: 'up' } },
			{ actor: JULIE_ID, hoursAgo: 1, metadata: { type: 'feedback', vote: 'down', explanation: 'Wrong totals' } },
			{ actor: MARC_ID, hoursAgo: 5 * 24, metadata: { type: 'favorite', favorited: true } },
			{ actor: MARC_ID, hoursAgo: 4 * 24, metadata: { type: 'favorite', favorited: false } },
		]);

		const audience = await getAssetAudience({ assetType: 'story', storyId: STORY_ID }, NOW);

		expect(audience.activity).toEqual([
			expect.objectContaining({ actorName: 'Julie Roux', type: 'feedback', count: 2, vote: 'down' }),
			expect.objectContaining({ actorName: 'Marc Dubois', type: 'favorite', count: 2, favorited: false }),
		]);
		expect(audience.activity[0].explanation).toBe('Wrong totals');
	});

	it("counts a chat's story downloads but not its stories' views", async () => {
		await insertEvent({ assetType: 'chat', actor: MARC_ID, metadata: { type: 'page_view' } });
		await insertEvent({
			assetType: 'story',
			actor: JULIE_ID,
			storyId: STORY_ID,
			metadata: { type: 'download', format: 'pdf' },
		});
		await insertEvent({ assetType: 'story', actor: JULIE_ID, storyId: STORY_ID, metadata: { type: 'page_view' } });

		const audience = await getAssetAudience({ assetType: 'chat', chatId: CHAT_ID }, NOW);

		expect(audience.totals.page_view.current).toBe(1);
		expect(audience.totals.download.current).toBe(1);
	});
});

async function insertStoryEvents(
	events: {
		actor: string;
		hoursAgo?: number;
		createdAt?: Date;
		metadata: AnalyticsEventMetadata;
		storyId?: string;
	}[],
) {
	for (const event of events) {
		await insertEvent({ assetType: 'story', storyId: STORY_ID, ...event });
	}
}

function uniqueReaderIds(activity: { type: string; actorUserId: string | null }[]) {
	return new Set(activity.filter((row) => row.type === 'page_view' && row.actorUserId).map((row) => row.actorUserId));
}

async function insertEvent(event: {
	assetType: 'chat' | 'story';
	actor: string;
	metadata: AnalyticsEventMetadata;
	storyId?: string;
	hoursAgo?: number;
	createdAt?: Date;
}) {
	await db.insert(s.analyticsEvent).values({
		projectId: PROJECT_ID,
		type: event.metadata.type,
		assetType: event.assetType,
		actorUserId: event.actor,
		chatId: CHAT_ID,
		storyId: event.storyId,
		metadata: event.metadata,
		createdAt: event.createdAt ?? new Date(NOW.getTime() - (event.hoursAgo ?? 1) * HOUR_MS),
	});
}
