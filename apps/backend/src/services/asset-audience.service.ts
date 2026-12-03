import type { AnalyticsEventMetadata } from '@nao/shared/types';

import * as audienceQueries from '../queries/asset-audience.queries';
import type { AssetAudience, AudienceActivity, AudienceAsset, AudienceEventType } from '../types/asset-audience';
import { AUDIENCE_EVENT_TYPES } from '../types/asset-audience';
import { listUtcDays, startOfUtcDay } from '../utils/monitoring-stats';

const DAY_MS = 24 * 60 * 60_000;
const PERIOD_DAYS = 14;

/** Fetches 28 days of counts so each total for the last 14 days can be compared with the 14 days before. */
export async function getAssetAudience(asset: AudienceAsset, now = new Date()): Promise<AssetAudience> {
	const since = startOfUtcDay(now.getTime() - (PERIOD_DAYS - 1) * DAY_MS);
	const previousSince = new Date(since.getTime() - PERIOD_DAYS * DAY_MS);
	const [eventsByDay, activity, votes] = await Promise.all([
		audienceQueries.countAudienceEventsByDay(asset, previousSince),
		audienceQueries.listAudienceActivity(asset, since),
		audienceQueries.listAudienceVotes(asset, since),
	]);
	const days = listUtcDays(previousSince, now);
	const currentDays = days.slice(PERIOD_DAYS);
	const counts = new Map(eventsByDay.map((row) => [`${row.type}:${row.day}`, Number(row.events)]));
	const countOn = (type: AudienceEventType, dayList: string[]) =>
		dayList.map((day) => counts.get(`${type}:${day}`) ?? 0);
	const latestVotes = latestVoteByPerson(votes);

	return {
		totals: byType((type) => ({
			current: sum(countOn(type, currentDays)),
			previous: sum(countOn(type, days.slice(0, PERIOD_DAYS))),
		})),
		days: currentDays,
		daily: byType((type) => countOn(type, currentDays)),
		activity: activity
			.flatMap((row): AudienceActivity[] =>
				row.lastAt && isAudienceEventType(row.type)
					? [
							{
								actorName: row.actorName,
								type: row.type,
								count: Number(row.events),
								lastAt: row.lastAt,
								...toVote(latestVotes.get(`${row.type}:${row.actorUserId}`)),
							},
						]
					: [],
			)
			.sort((left, right) => right.lastAt.getTime() - left.lastAt.getTime()),
	};
}

function latestVoteByPerson(
	votes: Awaited<ReturnType<typeof audienceQueries.listAudienceVotes>>,
): Map<string, AnalyticsEventMetadata | null> {
	const latest = new Map<string, AnalyticsEventMetadata | null>();
	for (const vote of votes) {
		const key = `${vote.type}:${vote.actorUserId}`;
		if (!latest.has(key)) {
			latest.set(key, vote.metadata);
		}
	}
	return latest;
}

function toVote(metadata: AnalyticsEventMetadata | null | undefined): Partial<AudienceActivity> {
	if (metadata?.type === 'feedback') {
		return { vote: metadata.vote, explanation: metadata.explanation };
	}
	if (metadata?.type === 'favorite') {
		return { favorited: metadata.favorited };
	}
	return {};
}

function byType<T>(build: (type: AudienceEventType) => T): Record<AudienceEventType, T> {
	return Object.fromEntries(AUDIENCE_EVENT_TYPES.map((type) => [type, build(type)])) as Record<AudienceEventType, T>;
}

function isAudienceEventType(type: string): type is AudienceEventType {
	return (AUDIENCE_EVENT_TYPES as readonly string[]).includes(type);
}

function sum(values: number[]): number {
	return values.reduce((total, value) => total + value, 0);
}
