import type { NaoEventType, NaoRunEventType, RunOutcome, UserRole } from '@nao/shared/types';

import type { DBTestRun } from '../db/abstractSchema';
import { env } from '../env';
import { startAutomationRun } from '../handlers/automation.handler';
import type { AutomationWithSchedule } from '../queries/automation.queries';
import * as automationQueries from '../queries/automation.queries';
import * as projectQueries from '../queries/project.queries';
import type { AutomationTriggerEvent, RecommendationRunTriggerEvent, RunTriggerEvent } from '../types/automation';
import { logger } from '../utils/logger';
import { assertProjectCloudBillingAccess, isProjectUserReadOnly } from './cloud-billing-access.service';

const CONTEXT_EVENT_OWNER_ROLES: readonly UserRole[] = ['admin', 'context_admin'];
const MAX_LISTED_FAILED_TESTS = 20;

type EndedTestRun = Pick<
	DBTestRun,
	'id' | 'projectId' | 'status' | 'errorMessage' | 'passedAttempts' | 'totalAttempts'
>;

type EndedRecommendationRun = {
	projectId: string;
	outcome: RunOutcome;
	errorMessage?: string | null;
	newRecommendations?: RecommendationRunTriggerEvent['newRecommendations'];
	updatedCount?: number;
	resolvedCount?: number;
};

type EventTriggeredAutomations = {
	projectId: string;
	eventType: NaoEventType;
	event: AutomationTriggerEvent;
	matches: (automation: AutomationWithSchedule) => boolean;
	canOwnerReceive: (automation: AutomationWithSchedule) => Promise<boolean>;
};

/** Starts the automations listening to the end of scheduled test runs. A cancelled run is no outcome. */
export async function triggerTestRunAutomations(
	run: EndedTestRun,
	results: { testName: string; passed: boolean }[],
): Promise<void> {
	const outcome = getTestRunOutcome(run);
	if (!outcome) {
		return;
	}
	await triggerRunOutcomeAutomations(run.projectId, {
		kind: 'test_run',
		outcome,
		errorMessage: run.status === 'failed' ? (run.errorMessage ?? 'The run stopped before it finished.') : null,
		passedAttempts: run.passedAttempts,
		totalAttempts: run.totalAttempts,
		failedTests: listFailedTests(results),
		url: toAbsoluteUrl(`/context-hub?testRun=${run.id}`),
	});
}

/** Starts the automations listening to the end of context recommendations runs. */
export async function triggerRecommendationRunAutomations(run: EndedRecommendationRun): Promise<void> {
	await triggerRunOutcomeAutomations(run.projectId, {
		kind: 'recommendation_run',
		outcome: run.outcome,
		errorMessage: run.errorMessage ?? null,
		newRecommendations: run.newRecommendations ?? [],
		updatedCount: run.updatedCount ?? 0,
		resolvedCount: run.resolvedCount ?? 0,
		url: toAbsoluteUrl('/settings/recommendations'),
	});
}

/** Starts every automation of the project listening to this event, whose owner may still receive it. */
export async function startEventTriggeredAutomations({
	projectId,
	eventType,
	event,
	matches,
	canOwnerReceive,
}: EventTriggeredAutomations): Promise<void> {
	const automations = await automationQueries.listEventTriggeredAutomations(projectId, eventType);
	const candidates = automations.filter((automation) => isListening(automation, eventType) && matches(automation));
	if (candidates.length === 0) {
		return;
	}

	await assertProjectCloudBillingAccess(projectId);
	for (const automation of candidates) {
		if (!(await canOwnerReceive(automation)) || (await isProjectUserReadOnly(projectId, automation.userId))) {
			continue;
		}
		const run = await startAutomationRun(automation.id, {
			billingAccessVerifiedProjectId: projectId,
			requireEnabled: false,
			trigger: eventType,
			triggerEvent: event,
		});
		logger.info(`${eventType} event triggered automation run`, {
			source: 'system',
			projectId,
			context: { automationId: automation.id, runId: run.id },
		});
	}
}

/** Tests, recommendations and chat feedback are only open to the roles that manage the context. */
export function canRoleReceiveContextEvents(role: UserRole | null): boolean {
	return role !== null && CONTEXT_EVENT_OWNER_ROLES.includes(role);
}

/** The event is recorded whatever happens here: a failing trigger is logged, never thrown at its caller. */
export async function runWhenAutomationsEnabled(eventType: NaoEventType, trigger: () => Promise<void>): Promise<void> {
	if (!env.BETA_AUTOMATIONS_ENABLED) {
		return;
	}
	try {
		await trigger();
	} catch (error) {
		logger.error(`Failed to trigger ${eventType} automations: ${String(error)}`, { source: 'system' });
	}
}

export function toAbsoluteUrl(path: string): string {
	return `${env.BETTER_AUTH_URL.replace(/\/$/, '')}${path}`;
}

async function triggerRunOutcomeAutomations(projectId: string, event: RunTriggerEvent): Promise<void> {
	const eventType: NaoRunEventType = event.kind;
	await runWhenAutomationsEnabled(eventType, () =>
		startEventTriggeredAutomations({
			projectId,
			eventType,
			event,
			matches: (automation) => Boolean(automation.eventTriggers[eventType]?.outcomes.includes(event.outcome)),
			canOwnerReceive: async (automation) =>
				canRoleReceiveContextEvents(await projectQueries.getUserRoleInProject(projectId, automation.userId)),
		}),
	);
}

/** A paused schedule stops every trigger of the automation, like it does for the webhook. */
function isListening(automation: AutomationWithSchedule, eventType: NaoEventType): boolean {
	const isSchedulePaused = Boolean(automation.scheduledJob) && !automation.enabled;
	return Boolean(automation.eventTriggers[eventType]?.enabled) && !isSchedulePaused;
}

function getTestRunOutcome(run: EndedTestRun): RunOutcome | null {
	if (run.status === 'failed') {
		return 'failed';
	}
	if (run.status !== 'completed') {
		return null;
	}
	return run.passedAttempts === run.totalAttempts ? 'succeeded' : 'failed';
}

function listFailedTests(results: { testName: string; passed: boolean }[]): string[] {
	const failedTests = new Set(results.filter((result) => !result.passed).map((result) => result.testName));
	return [...failedTests].slice(0, MAX_LISTED_FAILED_TESTS);
}
