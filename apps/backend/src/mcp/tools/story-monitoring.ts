import type { McpServer } from '@modelcontextprotocol/server';
import { BULK_ITEMS_LIMIT } from '@nao/shared';
import { z } from 'zod';

import * as storyQueries from '../../queries/story.queries';
import {
	applyStoryAdminAction,
	getStoriesMonitoring,
	getStoryMonitoring,
} from '../../services/story-monitoring.service';
import type {
	StoryAdminAction,
	StoryDeliveryRun,
	StoryMonitoringRow,
	StoryRefreshRun,
} from '../../types/story-monitoring';
import type { McpContext } from '../logging';
import { jsonToolResult, mcpErrorMessage, NAO_DATA_READ_ONLY_TOOL, registerMcpTool } from './register-mcp-tool';
import { mergeLiveSettings, NOT_LIVE_SETTINGS, STORY_LIVE_INPUT, type StoryLiveInput } from './story-live-settings';

const DEFAULT_STORY_LIMIT = 100;
const MAX_STORY_LIMIT = 500;
const LAST_FAILURES_LIMIT = 5;

const GET_STORIES_MONITORING_DESCRIPTION =
	'List the stories of the whole nao project, private ones included, with who reads each one, how its refreshes ' +
	'go and what it costs in LLM calls over the last 14 days (admins only). The same data as ' +
	'Settings › Monitoring › Stories.\n\n' +
	'USE WHEN: the user asks which stories are read, which live stories refresh for nobody, which ones fail or ' +
	'cost too much, or wants to clean up stories.\n' +
	'Returns the stories that cost the most first. Their IDs are accepted by `bulk_update_stories`.';

const GET_STORY_MONITORING_DESCRIPTION =
	'Fetch the monitoring of one story of the project (admins only): its refresh schedule, its latest failed ' +
	'refreshes and deliveries with their error, and its cost and refreshes per day over the last 14 days.\n\n' +
	'USE WHEN: a story from `get_stories_monitoring` fails or costs too much and you need to know why.\n' +
	'`lastFailures` only covers the runs counted in `runs`: the refreshes since `refresh.runsSince` and the ' +
	'latest sends, 12 at most. An older failure does not show.';

const BULK_UPDATE_STORIES_DESCRIPTION =
	'Apply one change to several stories of the project at once, whoever owns them (admins only): `archive` them, ' +
	'`restore` archived ones, `set_live` to change or stop their refresh schedule, `set_cost_limit` to change ' +
	'the daily cost that alerts their owner, or `disable_public_link` to stop their public links working.\n\n' +
	'USE WHEN: the user has explicitly confirmed the exact stories and changes. Archiving also stops the refreshes ' +
	'and the scheduled sends of a story.\n' +
	'A story that refuses the change is listed in `failed` and does not stop the others.';

const STORY_FILTERS = {
	over_limit: (story) => story.costPerDay > story.limit,
	unread: (story) => story.status === 'live' && story.views === 0,
	failing: (story) => story.failureRate >= 0.05,
	public_link: (story) => story.hasPublicLink,
} satisfies Record<string, (story: StoryMonitoringRow) => boolean>;

const STORY_STATUSES = ['live', 'not_live', 'archived'] as const;
const BULK_ACTIONS = ['archive', 'restore', 'set_live', 'set_cost_limit', 'disable_public_link'] as const;

const STORY_ID_INPUT = z.string().describe('Story UUID, from `get_stories_monitoring.stories[].id`. Not the slug.');
const PERIOD_VALUE_SCHEMA = z.object({ current: z.number(), previous: z.number() });
const ISO_DATE_SCHEMA = z.string().nullable();

type BulkUpdateInput = {
	story_ids: string[];
	action: (typeof BULK_ACTIONS)[number];
	live?: StoryLiveInput;
	daily_cost_limit_usd?: number | null;
};

/** What admins do in Settings › Monitoring › Stories, for the clients they connect to nao. */
export function registerStoryMonitoringTools(server: McpServer, ctx: McpContext): void {
	if (ctx.role !== 'admin') {
		return;
	}

	registerMcpTool(server, ctx, {
		name: 'get_stories_monitoring',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'Get Stories Monitoring',
		description: GET_STORIES_MONITORING_DESCRIPTION,
		inputSchema: {
			only: z
				.enum(['over_limit', 'unread', 'failing', 'public_link'])
				.optional()
				.describe(
					'`over_limit`: cost per day above the story limit. `unread`: live with no view in 14 days. ' +
						'`failing`: at least 5% of the refreshes failed. `public_link`: anyone with its link can ' +
						'open it without signing in.',
				),
			status: z.enum(STORY_STATUSES).optional(),
			limit: z.number().int().min(1).max(MAX_STORY_LIMIT).default(DEFAULT_STORY_LIMIT),
		},
		outputSchema: {
			kpis: z
				.object({
					views: PERIOD_VALUE_SCHEMA,
					readers: PERIOD_VALUE_SCHEMA,
					refreshes: PERIOD_VALUE_SCHEMA,
					failedRefreshes: PERIOD_VALUE_SCHEMA,
					costUsd: PERIOD_VALUE_SCHEMA,
				})
				.describe('Whole project: the last 14 days in `current`, the 14 days before in `previous`.'),
			matchingStories: z.number().describe('Stories matching the filters, before `limit`.'),
			stories: z.array(
				z.object({
					id: z.string(),
					title: z.string(),
					owner: z.string(),
					status: z.enum(STORY_STATUSES),
					schedule: z.string().describe('Refresh schedule in plain words, or `—` when not live.'),
					hasPublicLink: z.boolean().describe('Anyone with its public link can open it without signing in.'),
					views: z.number(),
					readers: z.number().describe('Distinct people who opened the story.'),
					lastReadAt: ISO_DATE_SCHEMA,
					refreshes: z.number(),
					failureRate: z.number().describe('Share of the refreshes that failed, from 0 to 1.'),
					costPerDayUsd: z.number().describe('Mean LLM cost per day over the last 7 days.'),
					dailyCostLimitUsd: z.number().describe('Daily cost that alerts the owner.'),
				}),
			),
		},
		handler: async ({
			only,
			status,
			limit,
		}: {
			only?: keyof typeof STORY_FILTERS;
			status?: string;
			limit: number;
		}) => {
			const monitoring = await getStoriesMonitoring(ctx.projectId);
			const matching = monitoring.stories
				.filter((story) => (!only || STORY_FILTERS[only](story)) && (!status || story.status === status))
				.sort((left, right) => right.costPerDay - left.costPerDay);
			return jsonToolResult({
				kpis: monitoring.kpis,
				matchingStories: matching.length,
				stories: matching.slice(0, limit).map(toStoryOutput),
			});
		},
	});

	registerMcpTool(server, ctx, {
		name: 'get_story_monitoring',
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'Get Story Monitoring',
		description: GET_STORY_MONITORING_DESCRIPTION,
		inputSchema: { story_id: STORY_ID_INPUT },
		errorMessage: (error) =>
			describeError(
				error,
				'get_story_monitoring',
				'Check the story ID and that it belongs to this project, then try again.',
			),
		handler: async ({ story_id }: { story_id: string }) => {
			if ((await storyQueries.getStoryProjectId(story_id)) !== ctx.projectId) {
				throw new Error(`Story not found: ${story_id}`);
			}
			const monitoring = await getStoryMonitoring(story_id, ctx.userId);
			const { refresh, delivery } = monitoring;
			return jsonToolResult({
				id: story_id,
				title: monitoring.title,
				isLive: monitoring.isLive,
				dailyCostLimitUsd: monitoring.dailyCostLimitUsd,
				refresh: {
					schedule: refresh.cron,
					scheduleDescription: refresh.scheduleDescription,
					lastAt: toIso(refresh.lastAt),
					nextAt: toIso(refresh.nextAt),
					runsSince: refresh.windowStart.toISOString(),
					runs: refresh.runs.length,
					failedRuns: refresh.runs.filter((run) => run.status === 'failed').length,
					missedRuns: refresh.runs.filter((run) => run.status === 'missed').length,
					lastFailures: lastFailures(refresh.runs).map(toRefreshFailure),
				},
				delivery: delivery && {
					enabled: delivery.enabled,
					schedule: delivery.cron,
					channels: delivery.channels,
					lastAt: toIso(delivery.lastAt),
					nextAt: toIso(delivery.nextAt),
					runs: delivery.runs.length,
					lastFailures: lastFailures(delivery.runs).map(toDeliveryFailure),
				},
				days: monitoring.days.map(({ day, costUsd, refreshes, failedRefreshes }) => ({
					day,
					costUsd,
					refreshes,
					failedRefreshes,
				})),
			});
		},
	});

	registerMcpTool(server, ctx, {
		name: 'bulk_update_stories',
		title: 'Bulk Update Stories',
		annotations: {
			readOnlyHint: false,
			destructiveHint: true,
			idempotentHint: false,
			openWorldHint: true,
		},
		description: BULK_UPDATE_STORIES_DESCRIPTION,
		inputSchema: {
			story_ids: z.array(STORY_ID_INPUT).min(1).max(BULK_ITEMS_LIMIT),
			action: z.enum(BULK_ACTIONS),
			live: STORY_LIVE_INPUT.unwrap()
				.optional()
				.describe(
					'For `set_live`: the live settings every story gets, replacing its own. `{ "enabled": false }` ' +
						'stops the refreshes. An omitted `refresh_schedule` means refresh by hand only.',
				),
			daily_cost_limit_usd: z
				.number()
				.positive()
				.max(10_000)
				.nullable()
				.optional()
				.describe('For `set_cost_limit`: the new limit in USD per day, or null for the default limit.'),
		},
		outputSchema: {
			updated: z.array(z.string()).describe('UUIDs of the stories that were changed.'),
			failed: z.array(z.object({ storyId: z.string(), title: z.string().nullable(), error: z.string() })),
		},
		errorMessage: (error) =>
			describeError(
				error,
				'bulk_update_stories',
				'Check the story IDs, action-specific settings, and project permissions, then try again.',
			),
		handler: async (input: BulkUpdateInput) => {
			const result = await applyStoryAdminAction(ctx.projectId, input.story_ids, toAdminAction(input), {
				id: ctx.userId,
				role: ctx.role,
				projectId: ctx.projectId,
				canEnablePublicLinks: false,
			});
			return jsonToolResult({ ...result });
		},
	});
}

function toAdminAction(input: BulkUpdateInput): StoryAdminAction {
	switch (input.action) {
		case 'archive':
		case 'restore':
		case 'disable_public_link':
			return { type: input.action };
		case 'set_live':
			if (!input.live) {
				throw new Error('`live` is required for the `set_live` action.');
			}
			return { type: 'set_schedule', settings: mergeLiveSettings(NOT_LIVE_SETTINGS, input.live) };
		case 'set_cost_limit':
			if (input.daily_cost_limit_usd === undefined) {
				throw new Error('`daily_cost_limit_usd` is required for the `set_cost_limit` action.');
			}
			return { type: 'set_cost_limit', limitUsd: input.daily_cost_limit_usd };
	}
}

function toStoryOutput(story: StoryMonitoringRow) {
	return {
		id: story.id,
		title: story.title,
		owner: story.owner,
		status: story.status,
		schedule: story.schedule,
		hasPublicLink: story.hasPublicLink,
		views: story.views,
		readers: story.readers,
		lastReadAt: toIso(story.lastReadAt),
		refreshes: story.refreshes,
		failureRate: story.failureRate,
		costPerDayUsd: story.costPerDay,
		dailyCostLimitUsd: story.limit,
	};
}

function lastFailures<Run extends { status: string }>(runs: Run[]): Run[] {
	return runs.filter((run) => run.status === 'failed' || run.status === 'partial').slice(-LAST_FAILURES_LIMIT);
}

function toRefreshFailure(run: StoryRefreshRun) {
	return {
		startedAt: run.startedAt.toISOString(),
		error: run.error,
		failedSteps: run.steps
			.filter((step) => step.status === 'failed')
			.map((step) => ({ id: step.id, kind: step.kind, error: step.error ?? null })),
	};
}

function toDeliveryFailure(run: StoryDeliveryRun) {
	return {
		startedAt: run.startedAt.toISOString(),
		error: run.error,
		refreshFailed: run.refreshFailed,
		failedChannels: run.channels.filter((channel) => channel.failed > 0),
	};
}

function toIso(date: Date | null): string | null {
	return date?.toISOString() ?? null;
}

function describeError(error: unknown, toolName: string, correctiveAction: string): string {
	return mcpErrorMessage(toolName, error instanceof Error ? error.message : undefined, correctiveAction);
}
