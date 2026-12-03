import type { PeriodValue } from './monitoring';

export const AUDIENCE_EVENT_TYPES = ['page_view', 'download', 'fork', 'favorite', 'feedback'] as const;
export type AudienceEventType = (typeof AUDIENCE_EVENT_TYPES)[number];

export type AudienceAsset = { assetType: 'story'; storyId: string } | { assetType: 'chat'; chatId: string };

/** One row in the audience activity list. Views are individual visits; other types stay grouped per person. */
export interface AudienceActivity {
	actorUserId: string | null;
	actorName: string | null;
	type: AudienceEventType;
	count: number;
	lastAt: Date;
	/** Time spent on this visit, when we recorded it. */
	durationMs?: number | null;
	/** The person's latest vote, for feedback. */
	vote?: 'up' | 'down';
	explanation?: string;
	/** Whether the person's latest favorite still stands. */
	favorited?: boolean;
}

/** The last 14 days of an asset's audience, and the 14 days before them. */
export interface AssetAudience {
	totals: Record<AudienceEventType, PeriodValue<number>>;
	/** The last 14 UTC days (`YYYY-MM-DD`), oldest first. */
	days: string[];
	/** Events on each of `days`. */
	daily: Record<AudienceEventType, number[]>;
	/** Most recent first. */
	activity: AudienceActivity[];
}
