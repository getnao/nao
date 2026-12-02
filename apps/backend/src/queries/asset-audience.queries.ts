import { and, count, desc, eq, gte, inArray, max, or } from 'drizzle-orm';

import s from '../db/abstractSchema';
import { db } from '../db/db';
import type { AudienceAsset } from '../types/asset-audience';
import { AUDIENCE_EVENT_TYPES } from '../types/asset-audience';
import { getDateExpr } from './usage.queries';

export async function countAudienceEventsByDay(asset: AudienceAsset, since: Date) {
	const day = getDateExpr(s.analyticsEvent.createdAt, 'day');
	return db
		.select({ day: day.as('day'), type: s.analyticsEvent.type, events: count() })
		.from(s.analyticsEvent)
		.where(audienceEventsSince(asset, since))
		.groupBy(day, s.analyticsEvent.type)
		.execute();
}

export async function listAudienceActivity(asset: AudienceAsset, since: Date) {
	return db
		.select({
			actorUserId: s.analyticsEvent.actorUserId,
			actorName: s.user.name,
			type: s.analyticsEvent.type,
			events: count(),
			lastAt: max(s.analyticsEvent.createdAt),
		})
		.from(s.analyticsEvent)
		.leftJoin(s.user, eq(s.user.id, s.analyticsEvent.actorUserId))
		.where(audienceEventsSince(asset, since))
		.groupBy(s.analyticsEvent.actorUserId, s.user.name, s.analyticsEvent.type)
		.execute();
}

/** Newest first, so the first row of each person is the vote that still counts. */
export async function listAudienceVotes(asset: AudienceAsset, since: Date) {
	return db
		.select({
			actorUserId: s.analyticsEvent.actorUserId,
			type: s.analyticsEvent.type,
			metadata: s.analyticsEvent.metadata,
		})
		.from(s.analyticsEvent)
		.where(and(audienceEventsSince(asset, since), inArray(s.analyticsEvent.type, ['favorite', 'feedback'])))
		.orderBy(desc(s.analyticsEvent.createdAt))
		.execute();
}

/** A chat's audience also counts the downloads of its stories. */
function audienceEventsSince(asset: AudienceAsset, since: Date) {
	const ofAsset =
		asset.assetType === 'story'
			? and(eq(s.analyticsEvent.assetType, 'story'), eq(s.analyticsEvent.storyId, asset.storyId))
			: and(
					eq(s.analyticsEvent.chatId, asset.chatId),
					or(eq(s.analyticsEvent.assetType, 'chat'), eq(s.analyticsEvent.type, 'download')),
				);
	return and(ofAsset, inArray(s.analyticsEvent.type, AUDIENCE_EVENT_TYPES), gte(s.analyticsEvent.createdAt, since));
}
