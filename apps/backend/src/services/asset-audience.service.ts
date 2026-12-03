import type { AnalyticsEventMetadata } from '@nao/shared/types';

import * as audienceQueries from '../queries/asset-audience.queries';
import type { AssetAudience, AudienceActivity, AudienceAsset, AudienceEventType } from '../types/asset-audience';
import { AUDIENCE_EVENT_TYPES } from '../types/asset-audience';
import { listUtcDays, startOfUtcDay } from '../utils/monitoring-stats';

const DAY_MS = 24 * 60 * 60_000;
const PERIOD_DAYS = 14;
const SESSION_GAP_MS = 60 * 60 * 1_000;

type ViewEventRow = Awaited<ReturnType<typeof audienceQueries.listAudienceViewEvents>>[number];

interface ViewSession {
	actorUserId: string | null;
	actorName: string | null;
	timestamp: Date;
	durationMs: number | null;
}

/** Fetches 28 days of counts so each total for the last 14 days can be compared with the 14 days before. */
export async function getAssetAudience(asset: AudienceAsset, now = new Date()): Promise<AssetAudience> {
	const since = startOfUtcDay(now.getTime() - (PERIOD_DAYS - 1) * DAY_MS);
	const previousSince = new Date(since.getTime() - PERIOD_DAYS * DAY_MS);
	const [eventsByDay, activity, votes, viewEvents] = await Promise.all([
		audienceQueries.countAudienceEventsByDay(asset, previousSince),
		audienceQueries.listAudienceActivity(asset, since),
		audienceQueries.listAudienceVotes(asset, since),
		audienceQueries.listAudienceViewEvents(asset, previousSince),
	]);
	const days = listUtcDays(previousSince, now);
	const currentDays = days.slice(PERIOD_DAYS);
	const counts = new Map(eventsByDay.map((row) => [`${row.type}:${row.day}`, Number(row.events)]));
	const countOn = (type: AudienceEventType, dayList: string[]) =>
		dayList.map((day) => counts.get(`${type}:${day}`) ?? 0);
	const latestVotes = latestVoteByPerson(votes);
	const sessions = toViewSessions(viewEvents);
	const currentSessions = sessions.filter(
		(session) => session.timestamp.getTime() >= since.getTime() && session.timestamp.getTime() <= now.getTime(),
	);
	const previousSessions = sessions.filter((session) => {
		const time = session.timestamp.getTime();
		return time >= previousSince.getTime() && time < since.getTime();
	});
	const sessionsByDay = countSessionsByDay(currentSessions, currentDays);

	return {
		totals: byType((type) =>
			type === 'page_view'
				? { current: currentSessions.length, previous: previousSessions.length }
				: {
						current: sum(countOn(type, currentDays)),
						previous: sum(countOn(type, days.slice(0, PERIOD_DAYS))),
					},
		),
		days: currentDays,
		daily: byType((type) => (type === 'page_view' ? sessionsByDay : countOn(type, currentDays))),
		activity: [
			...currentSessions.map(
				(session): AudienceActivity => ({
					actorUserId: session.actorUserId,
					actorName: session.actorName,
					type: 'page_view',
					count: 1,
					lastAt: session.timestamp,
					durationMs: session.durationMs,
				}),
			),
			...activity.flatMap((row): AudienceActivity[] =>
				row.lastAt && isAudienceEventType(row.type)
					? [
							{
								actorUserId: row.actorUserId,
								actorName: row.actorName,
								type: row.type,
								count: Number(row.events),
								lastAt: row.lastAt,
								...toVote(latestVotes.get(`${row.type}:${row.actorUserId}`)),
							},
						]
					: [],
			),
		].sort((left, right) => right.lastAt.getTime() - left.lastAt.getTime()),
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

function toViewSessions(events: ViewEventRow[]): ViewSession[] {
	const byActor = new Map<string, ViewEventRow[]>();
	for (const event of events) {
		const key = event.actorUserId ?? 'anonymous';
		const group = byActor.get(key);
		if (group) {
			group.push(event);
		} else {
			byActor.set(key, [event]);
		}
	}

	return [...byActor.values()].flatMap((group) => {
		const actorUserId = group[0]?.actorUserId ?? null;
		const actorName = group[0]?.actorName ?? null;
		const segments: ViewSession[] = [];

		for (const row of group) {
			if (row.type === 'page_view') {
				segments.push({ actorUserId, actorName, timestamp: new Date(row.createdAt), durationMs: 0 });
			} else if (row.metadata?.type === 'view_duration') {
				const timestamp = timestampOf(row);
				if (timestamp) {
					segments.push({ actorUserId, actorName, timestamp, durationMs: row.metadata.durationMs });
				}
			}
		}

		return mergeSegmentsIntoSessions(segments).map((session) => ({
			...session,
			durationMs: session.durationMs && session.durationMs > 0 ? session.durationMs : null,
		}));
	});
}

function mergeSegmentsIntoSessions(segments: ViewSession[]): ViewSession[] {
	const sorted = segments.slice().sort((left, right) => left.timestamp.getTime() - right.timestamp.getTime());
	const sessions: ViewSession[] = [];
	let current: {
		actorUserId: string | null;
		actorName: string | null;
		start: Date;
		end: number;
		totalMs: number;
	} | null = null;

	for (const segment of sorted) {
		const start = segment.timestamp.getTime();
		const end = start + (segment.durationMs ?? 0);

		if (current && start - current.end < SESSION_GAP_MS) {
			current.end = Math.max(current.end, end);
			current.totalMs += segment.durationMs ?? 0;
			continue;
		}

		if (current) {
			sessions.push({
				actorUserId: current.actorUserId,
				actorName: current.actorName,
				timestamp: current.start,
				durationMs: current.totalMs,
			});
		}
		current = {
			actorUserId: segment.actorUserId,
			actorName: segment.actorName,
			start: segment.timestamp,
			end,
			totalMs: segment.durationMs ?? 0,
		};
	}

	if (current) {
		sessions.push({
			actorUserId: current.actorUserId,
			actorName: current.actorName,
			timestamp: current.start,
			durationMs: current.totalMs,
		});
	}

	return sessions;
}

function countSessionsByDay(sessions: ViewSession[], days: string[]): number[] {
	const counts = new Map<string, number>();
	for (const session of sessions) {
		const day = session.timestamp.toISOString().slice(0, 10);
		counts.set(day, (counts.get(day) ?? 0) + 1);
	}
	return days.map((day) => counts.get(day) ?? 0);
}

function timestampOf(row: ViewEventRow): Date | null {
	const createdAt = new Date(row.createdAt);
	if (Number.isNaN(createdAt.getTime())) {
		return null;
	}
	if (row.metadata?.type === 'view_duration' && Number.isFinite(row.metadata.startedAt)) {
		const startedAt = new Date(row.metadata.startedAt);
		if (!Number.isNaN(startedAt.getTime()) && startedAt.getTime() <= createdAt.getTime()) {
			return startedAt;
		}
	}
	return createdAt;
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
