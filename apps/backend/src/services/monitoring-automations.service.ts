import { NAO_EVENT_TYPES } from '@nao/shared/types';

import type { ProjectAutomationSummary } from '../queries/automation.queries';
import * as automationQueries from '../queries/automation.queries';
import { type AutomationRole, resolveAutomationRoles } from '../queries/automation-share.queries';
import type { AutomationRunRecord } from '../queries/monitoring-automations.queries';
import * as monitoringAutomationQueries from '../queries/monitoring-automations.queries';
import { AUTOMATION_RUN_STATUSES } from '../types/automation';
import type {
	AutomationMonitoringRow,
	AutomationRunFailure,
	AutomationRunsBucket,
	AutomationRunStatus,
	AutomationRunTrigger,
	AutomationsKpis,
	AutomationsMonitoring,
	MonitoringRange,
} from '../types/monitoring';
import {
	durationBetween,
	isInCurrentPeriod,
	listBucketKeys,
	type MonitoringWindow,
	percentile,
	ratio,
	resolveMonitoringWindow,
	toBucketKey,
} from '../utils/monitoring-stats';

const RECENT_FAILURE_LIMIT = 10;
const MEDIAN = 0.5;
const P95 = 0.95;

/** How the project's automations ran over the range: volumes, failures, triggers and durations. */
export async function getAutomationsMonitoring(
	projectId: string,
	userId: string,
	range: MonitoringRange,
): Promise<AutomationsMonitoring> {
	const window = resolveMonitoringWindow(range);
	const automations = await automationQueries.listProjectAutomations(projectId);
	const runs = await monitoringAutomationQueries.listProjectAutomationRunsSince(projectId, window.previousSince);
	const viewerRoles = await resolveAutomationRoles(projectId, automations, userId);
	const currentRuns = runs.filter((run) => isInCurrentPeriod(run.startedAt, window));
	const previousRuns = runs.filter((run) => run.startedAt < window.since);

	return {
		range,
		kpis: buildKpis(currentRuns, previousRuns, automations),
		runsOverTime: buildRunsOverTime(currentRuns, window),
		automations: buildAutomationRows(automations, currentRuns, window, viewerRoles),
		recentFailures: listRecentFailures(currentRuns),
	};
}

function buildKpis(
	currentRuns: AutomationRunRecord[],
	previousRuns: AutomationRunRecord[],
	automations: ProjectAutomationSummary[],
): AutomationsKpis {
	const durations = listDurations(currentRuns);
	return {
		runs: { current: currentRuns.length, previous: previousRuns.length },
		failedRuns: { current: countFailed(currentRuns), previous: countFailed(previousRuns) },
		successRate: { current: successRate(currentRuns), previous: successRate(previousRuns) },
		durationP50Ms: percentile(durations, MEDIAN),
		durationP95Ms: percentile(durations, P95),
		activeAutomations: automations.filter(isAutomationActive).length,
		totalAutomations: automations.length,
	};
}

function buildRunsOverTime(runs: AutomationRunRecord[], window: MonitoringWindow): AutomationRunsBucket[] {
	return [...groupRunsByBucket(runs, window)].map(([bucket, bucketRuns]) => ({
		bucket,
		durationP50Ms: percentile(listDurations(bucketRuns), MEDIAN),
		...countStatuses(bucketRuns),
	}));
}

/** Every bucket of the window, in order, including the empty ones. */
function groupRunsByBucket(runs: AutomationRunRecord[], window: MonitoringWindow): Map<string, AutomationRunRecord[]> {
	const groups = new Map(listBucketKeys(window).map((bucket): [string, AutomationRunRecord[]] => [bucket, []]));
	for (const run of runs) {
		groups.get(toBucketKey(run.startedAt, window.range))?.push(run);
	}
	return groups;
}

function countStatuses(runs: AutomationRunRecord[]): Record<AutomationRunStatus, number> {
	const counts = Object.fromEntries(AUTOMATION_RUN_STATUSES.map((status) => [status, 0])) as Record<
		AutomationRunStatus,
		number
	>;
	for (const run of runs) {
		counts[run.status] += 1;
	}
	return counts;
}

/** Every automation of the project, including those that did not run, most failing first. */
function buildAutomationRows(
	automations: ProjectAutomationSummary[],
	runs: AutomationRunRecord[],
	window: MonitoringWindow,
	viewerRoles: Map<string, AutomationRole>,
): AutomationMonitoringRow[] {
	const runsByAutomation = groupRunsByAutomation(runs);
	return automations
		.map((automation) =>
			buildAutomationRow(
				automation,
				runsByAutomation.get(automation.id) ?? [],
				window,
				viewerRoles.has(automation.id),
			),
		)
		.sort((left, right) => right.failedRuns - left.failedRuns || right.runs - left.runs);
}

function groupRunsByAutomation(runs: AutomationRunRecord[]): Map<string, AutomationRunRecord[]> {
	const groups = new Map<string, AutomationRunRecord[]>();
	for (const run of runs) {
		const group = groups.get(run.automationId);
		if (group) {
			group.push(run);
		} else {
			groups.set(run.automationId, [run]);
		}
	}
	return groups;
}

function buildAutomationRow(
	automation: ProjectAutomationSummary,
	runs: AutomationRunRecord[],
	window: MonitoringWindow,
	canOpen: boolean,
): AutomationMonitoringRow {
	const failedRuns = countFailed(runs);
	const buckets = [...groupRunsByBucket(runs, window).values()];
	return {
		id: automation.id,
		title: automation.title,
		owner: automation.owner ? { id: automation.owner.id, name: automation.owner.name } : null,
		canOpen,
		isActive: isAutomationActive(automation),
		triggers: listConfiguredTriggers(automation),
		runs: runs.length,
		failedRuns,
		failureRate: ratio(failedRuns, runs.length),
		runsPerBucket: buckets.map((bucketRuns) => bucketRuns.length),
		failedPerBucket: buckets.map(countFailed),
		durationP50Ms: percentile(listDurations(runs), MEDIAN),
		lastRun:
			automation.lastRunStatus && automation.lastRunStartedAt
				? { status: automation.lastRunStatus, startedAt: automation.lastRunStartedAt }
				: null,
	};
}

function listRecentFailures(runs: AutomationRunRecord[]): AutomationRunFailure[] {
	return runs
		.filter((run) => run.status === 'failed')
		.reverse()
		.slice(0, RECENT_FAILURE_LIMIT)
		.map((run) => ({
			runId: run.id,
			automationId: run.automationId,
			automationTitle: run.automationTitle,
			trigger: run.trigger ?? 'unknown',
			startedAt: run.startedAt,
			errorMessage: run.errorMessage,
			chatId: run.chatId,
		}));
}

/** Scheduled automations are switched on and off by their schedule; others by their webhook and nao events. */
function isAutomationActive(automation: ProjectAutomationSummary): boolean {
	if (automation.cron) {
		return automation.enabled;
	}
	return listConfiguredTriggers(automation).length > 0;
}

function listConfiguredTriggers(automation: ProjectAutomationSummary): AutomationRunTrigger[] {
	const listensToEvents = NAO_EVENT_TYPES.some((eventType) => automation.eventTriggers[eventType]?.enabled);
	return [
		...(automation.cron ? (['schedule'] as const) : []),
		...(automation.webhookEnabled ? (['webhook'] as const) : []),
		...(listensToEvents ? (['feedback'] as const) : []),
	];
}

function successRate(runs: AutomationRunRecord[]): number | null {
	const completed = runs.filter((run) => run.status === 'completed').length;
	const finished = completed + countFailed(runs);
	return finished > 0 ? completed / finished : null;
}

function countFailed(runs: AutomationRunRecord[]): number {
	return runs.filter((run) => run.status === 'failed').length;
}

function listDurations(runs: AutomationRunRecord[]): number[] {
	return runs
		.filter((run) => run.status === 'completed' || run.status === 'failed')
		.map((run) => durationBetween(run.startedAt, run.completedAt))
		.filter((duration): duration is number => duration !== null);
}
