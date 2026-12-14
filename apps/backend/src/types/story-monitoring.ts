import type { NotificationChannel } from '@nao/shared/types';
import { z } from 'zod/v4';

import type { PeriodValue } from './monitoring';

export const DEFAULT_STORY_DAILY_COST_LIMIT_USD = 2;

export const storyLiveSettingsSchema = z.object({
	isLive: z.boolean(),
	isLiveTextDynamic: z.boolean(),
	cacheSchedule: z.string().nullable(),
	cacheScheduleDescription: z.string().nullable(),
});

/** What a project admin changes on several stories at once from Monitoring. */
export const storyAdminActionSchema = z.discriminatedUnion('type', [
	z.object({ type: z.literal('archive') }),
	z.object({ type: z.literal('restore') }),
	z.object({ type: z.literal('set_schedule'), settings: storyLiveSettingsSchema }),
	z.object({ type: z.literal('set_cost_limit'), limitUsd: z.number().positive().max(10_000).nullable() }),
	z.object({ type: z.literal('enable_public_link') }),
	z.object({ type: z.literal('disable_public_link') }),
]);
export type StoryAdminAction = z.infer<typeof storyAdminActionSchema>;

export interface StoryAdminActionResult {
	updated: string[];
	failed: { storyId: string; title: string | null; error: string }[];
}

export const STORY_MONITORING_TABS = ['refreshes', 'deliveries'] as const;
export type StoryMonitoringTab = (typeof STORY_MONITORING_TABS)[number];

/** One query of a refresh, or the model rewriting its text. */
export interface StoryRefreshStep {
	id: string;
	kind: 'query' | 'narrative';
	status: 'completed' | 'failed';
	durationMs: number;
	rows?: number;
	error?: string;
}

export interface StoryRefreshActivityPayload {
	queriesRefreshed: number;
	steps?: StoryRefreshStep[];
}

export interface StoryDeliveryChannelResult {
	channel: NotificationChannel;
	sent: number;
	failed: number;
	error?: string;
}

export type StoryDeliveryActivityPayload = {
	recipients: number;
	channels: StoryDeliveryChannelResult[];
	/** Nothing was sent because the refresh it waits for failed. */
	refreshFailed?: boolean;
};

export type StoryActivityStatus = 'running' | 'completed' | 'failed' | 'cancelled';
export type StoryActivityTrigger = 'schedule' | 'manual' | 'system';

export interface StoryRefreshRun {
	id: string;
	/** `missed` is a scheduled time that no refresh started for. */
	status: StoryActivityStatus | 'missed';
	trigger: StoryActivityTrigger;
	actorName: string | null;
	startedAt: Date;
	durationMs: number | null;
	costUsd: number;
	tokens: number;
	steps: StoryRefreshStep[];
	error: string | null;
}

export interface StoryDeliveryRun {
	id: string;
	/** `partial` reached some channels or recipients and failed on others. */
	status: StoryActivityStatus | 'partial';
	startedAt: Date;
	recipients: number;
	channels: StoryDeliveryChannelResult[];
	refreshFailed: boolean;
	error: string | null;
}

/** One UTC day (`YYYY-MM-DD`) of a story. */
export interface StoryMonitoringDay {
	day: string;
	costUsd: number;
	tokens: number;
	refreshes: number;
	failedRefreshes: number;
	durationP50Ms: number | null;
}

export interface StoryMonitoring {
	title: string;
	isLive: boolean;
	dailyCostLimitUsd: number;
	refresh: {
		cron: string | null;
		scheduleDescription: string | null;
		runsPerDay: number;
		lastAt: Date | null;
		nextAt: Date | null;
		/** Runs start here: the last day for dense schedules, more days as the schedule gets sparser. */
		windowStart: Date;
		runs: StoryRefreshRun[];
	};
	delivery: {
		enabled: boolean;
		cron: string | null;
		scheduleDescription: string | null;
		channels: NotificationChannel[];
		lastAt: Date | null;
		nextAt: Date | null;
		runs: StoryDeliveryRun[];
	} | null;
	/** The last 14 days, then the 14 before them for "vs previous" deltas. */
	days: StoryMonitoringDay[];
	previousDays: StoryMonitoringDay[];
	unseen: Record<StoryMonitoringTab, boolean>;
}

export type StoryMonitoringStatus = 'live' | 'not_live' | 'archived';

export interface StoryMonitoringRow {
	id: string;
	slug: string;
	chatId: string | null;
	title: string;
	owner: string;
	status: StoryMonitoringStatus;
	schedule: string;
	hasPublicLink: boolean;
	views: number;
	readers: number;
	lastReadAt: Date | null;
	refreshes: number;
	failureRate: number;
	/** Mean over the last 7 days. */
	costPerDay: number;
	limit: number;
	/** The last 14 days. */
	dailyCost: number[];
}

/** The last 14 days of every story of the project, and the 14 days before them. */
export interface StoriesMonitoring {
	kpis: {
		views: PeriodValue<number>;
		readers: PeriodValue<number>;
		refreshes: PeriodValue<number>;
		failedRefreshes: PeriodValue<number>;
		costUsd: PeriodValue<number>;
	};
	daily: {
		day: string;
		views: number;
		readers: number;
		refreshes: number;
		failedRefreshes: number;
		costUsd: number;
	}[];
	stories: StoryMonitoringRow[];
}
