import type { AutomationEventTriggers, LlmProvider, UserRole } from '@nao/shared/types';
import { CronExpressionParser } from 'cron-parser';

import { canUseAdminAgent } from '../agents/profiles/admin-access';
import { env } from '../env';
import { AUTOMATION_JOB_NAME } from '../handlers/automation.handler';
import type { AutomationWithAccess, AutomationWithSchedule } from '../queries/automation.queries';
import * as automationQueries from '../queries/automation.queries';
import * as chatQueries from '../queries/chat.queries';
import * as projectQueries from '../queries/project.queries';
import * as scheduledJobQueries from '../queries/scheduled-job.queries';
import type { AutomationIntegrationConfig } from '../types/automation';
import { HandlerError } from '../utils/error';
import { canRoleReceiveContextEvents } from './automation-event-triggers.service';
import { canRoleReceiveChatFeedback } from './automation-feedback-trigger.service';
import { inferAutomationTitle } from './automation-title';
import { assertProjectCloudBillingAccess } from './cloud-billing-access.service';
import { nextCronTick } from './scheduler.service';
import { assertUserGroupFeature } from './user-group-feature-access.service';

/** Who manages automations, from the app or from the MCP: both go through the same checks. */
export interface AutomationActor {
	userId: string;
	projectId: string;
	role: UserRole | null;
}

export interface AutomationSettings {
	title: string;
	prompt: string;
	/** An empty cron means the automation has no schedule trigger. */
	cron: string;
	scheduleDescription?: string;
	adminMode: boolean;
	modelProvider?: LlmProvider;
	modelId?: string;
	llmConfigId?: string;
	enabled: boolean;
	mcpEnabled: boolean;
	mcpServers?: string[];
	integrations: AutomationIntegrationConfig;
	webhookEnabled: boolean;
	eventTriggers: AutomationEventTriggers;
}

export type NewAutomationSettings = Omit<AutomationSettings, 'title'> & {
	/** Inferred from the prompt when empty. */
	title?: string;
	/** The chat the automation was drafted in, which then follows the automation. */
	editorChatId?: string;
};

export function assertAutomationsEnabled(): void {
	if (!env.BETA_AUTOMATIONS_ENABLED) {
		throw new HandlerError('FORBIDDEN', 'Automations are disabled on this instance.');
	}
}

/** The automations the user owns or that are shared with them. */
export async function listAutomations(actor: AutomationActor) {
	assertAutomationsEnabled();
	return automationQueries.listAutomations(actor.projectId, actor.userId);
}

export async function getAutomation(actor: AutomationActor, id: string): Promise<AutomationWithAccess | null> {
	assertAutomationsEnabled();
	return automationQueries.getAutomation(actor.projectId, actor.userId, id, 'viewer');
}

export async function getAutomationWithRuns(actor: AutomationActor, id: string, runLimit?: number) {
	const automation = await getAutomation(actor, id);
	if (!automation) {
		return null;
	}
	const runs = await automationQueries.listAutomationRuns(actor.projectId, id, runLimit);
	return { automation, runs };
}

export async function createAutomation(
	actor: AutomationActor,
	settings: NewAutomationSettings,
): Promise<AutomationWithSchedule> {
	await assertCanManageAutomations(actor, { billing: true });
	await assertUserGroupFeature(actor.projectId, actor.userId, 'automationCreation');
	assertTriggers(settings, [actor.role]);
	assertCanManageAdminMode({ actorRole: actor.role, ownerRole: actor.role, enabled: settings.adminMode });
	const { cron, enabled, title, editorChatId, ...fields } = settings;
	const resolvedTitle =
		title?.trim() ||
		(await inferAutomationTitle(actor.projectId, actor.userId, settings.prompt, getModelSelection(settings)));
	const automation = await automationQueries.createAutomation({
		...toAutomationColumns(fields),
		title: resolvedTitle,
		paused: !enabled,
		projectId: actor.projectId,
		userId: actor.userId,
	});
	if (editorChatId) {
		await chatQueries.linkAutomationEditChat(editorChatId, actor.userId, automation);
	}
	return syncAutomationJob(automation, cron, enabled);
}

export async function updateAutomation(
	actor: AutomationActor,
	id: string,
	settings: AutomationSettings,
): Promise<AutomationWithSchedule | null> {
	await assertCanManageAutomations(actor, { billing: false });
	const current = await automationQueries.getAutomation(actor.projectId, actor.userId, id, 'editor');
	if (!current) {
		return null;
	}
	const ownerRole = await projectQueries.getUserRoleInProject(actor.projectId, current.userId);
	assertCanManageAdminMode({
		actorRole: actor.role,
		ownerRole,
		wasEnabled: current.adminMode,
		enabled: settings.adminMode,
	});
	assertTriggers(settings, [actor.role, ownerRole]);
	if (settings.enabled) {
		await assertProjectCloudBillingAccess(actor.projectId, actor.userId);
	}
	const { cron, enabled, ...fields } = settings;
	const automation = await automationQueries.updateAutomation(actor.projectId, id, {
		...toAutomationColumns(fields),
		title: fields.title,
		paused: !enabled,
	});
	if (!automation) {
		return null;
	}
	return syncAutomationJob(automation, cron, enabled);
}

/** Only enabling an automation needs billing access; disabling one does not. */
export async function setAutomationEnabled(
	actor: AutomationActor,
	id: string,
	enabled: boolean,
): Promise<AutomationWithSchedule | null> {
	await assertCanManageAutomations(actor, { billing: enabled });
	const automation = await automationQueries.getAutomation(actor.projectId, actor.userId, id, 'editor');
	if (!automation) {
		return null;
	}
	return setAutomationActive(automation, enabled, actor.role);
}

/** Only the owner deletes an automation. */
export async function deleteAutomation(actor: AutomationActor, id: string): Promise<boolean> {
	await assertCanManageAutomations(actor, { billing: false });
	const automation = await automationQueries.getAutomation(actor.projectId, actor.userId, id, 'owner');
	if (!automation) {
		return false;
	}
	if (automation.scheduledJobId) {
		await scheduledJobQueries.deleteJob(automation.scheduledJobId);
	}
	await automationQueries.deleteAutomation(actor.projectId, actor.userId, id);
	return true;
}

export function toAutomationSettings(automation: AutomationWithSchedule): AutomationSettings {
	return {
		title: automation.title,
		prompt: automation.prompt,
		cron: automation.cron,
		scheduleDescription: automation.scheduleDescription ?? undefined,
		adminMode: automation.adminMode,
		modelProvider: automation.modelProvider ?? undefined,
		modelId: automation.modelId ?? undefined,
		llmConfigId: automation.llmConfigId ?? undefined,
		enabled: automation.enabled,
		mcpEnabled: automation.mcpEnabled,
		mcpServers: automation.mcpServers ?? undefined,
		integrations: automation.integrations,
		webhookEnabled: automation.webhookEnabled,
		eventTriggers: automation.eventTriggers,
	};
}

/** The paused column is whether the automation is on. A scheduled job is paused too so it is not claimed. */
export async function setAutomationActive(
	automation: AutomationWithSchedule,
	active: boolean,
	actorRole: UserRole | null,
): Promise<AutomationWithSchedule> {
	if (active && automation.adminMode) {
		const ownerRole = await projectQueries.getUserRoleInProject(automation.projectId, automation.userId);
		assertCanManageAdminMode({ actorRole, ownerRole, enabled: true });
	}
	const restoresTurnedOffTriggers =
		active && !automation.cron && !automation.webhookEnabled && !hasEnabledEventTrigger(automation.eventTriggers);
	if (restoresTurnedOffTriggers) {
		return restoreTurnedOffTriggers(automation, actorRole);
	}
	await automationQueries.setAutomationPaused(automation.id, !active);
	if (automation.cron) {
		return syncAutomationJob(automation, automation.cron, active);
	}
	return { ...automation, paused: !active, enabled: active };
}

/**
 * Reconciles an automation's schedule trigger with its linked scheduled job.
 * An empty cron means the automation has no schedule trigger (e.g. it only
 * runs via webhook), so any existing job is removed and the link cleared.
 */
export async function syncAutomationJob(
	automation: Pick<AutomationWithSchedule, 'id'>,
	cron: string,
	enabled: boolean,
): Promise<AutomationWithSchedule> {
	const trimmedCron = cron.trim();
	if (!trimmedCron) {
		return removeAutomationSchedule(automation.id);
	}

	assertValidCron(trimmedCron);
	const uniqueKey = automationQueries.automationJobUniqueKey(automation.id);
	const runAt = nextCronTick(trimmedCron, new Date());
	if (!runAt) {
		throw new Error(`Invalid cron expression: ${trimmedCron}`);
	}

	const job = await scheduledJobQueries.upsertRecurringJob({
		name: AUTOMATION_JOB_NAME,
		cron: trimmedCron,
		uniqueKey,
		payload: { automationId: automation.id },
		runAt,
		status: enabled ? 'pending' : 'paused',
		resetRunAtOnConflict: true,
	});

	await automationQueries.linkAutomationJob(automation.id, job.id);
	const linked = await automationQueries.getAutomationById(automation.id);
	if (!linked) {
		throw new Error(`Automation not found after scheduling: ${automation.id}`);
	}
	return linked;
}

/** Viewers only read the automations shared with them. */
async function assertCanManageAutomations(actor: AutomationActor, { billing }: { billing: boolean }): Promise<void> {
	assertAutomationsEnabled();
	if (actor.role !== 'admin' && actor.role !== 'user' && actor.role !== 'context_admin') {
		throw new HandlerError('FORBIDDEN', 'Viewers cannot perform this action');
	}
	if (billing) {
		await assertProjectCloudBillingAccess(actor.projectId, actor.userId);
	}
}

/** Events reach the automation's owner and shape what its editors receive, so every one of them must be allowed. */
function assertTriggers(
	{ cron, webhookEnabled, eventTriggers }: Pick<AutomationSettings, 'cron' | 'webhookEnabled' | 'eventTriggers'>,
	roles: (UserRole | null)[],
): void {
	if (!cron.trim() && !webhookEnabled && !hasEnabledEventTrigger(eventTriggers)) {
		throw new HandlerError('BAD_REQUEST', 'Add at least one trigger.');
	}
	if (cron.trim()) {
		assertValidCron(cron.trim());
	}
	if (
		eventTriggers.feedback?.enabled &&
		eventTriggers.feedback.sources.includes('chat') &&
		!roles.every(canRoleReceiveChatFeedback)
	) {
		throw new HandlerError('FORBIDDEN', 'Only admins and context admins can trigger automations on chat feedback.');
	}
	const hasRunTrigger = Boolean(eventTriggers.test_run?.enabled || eventTriggers.recommendation_run?.enabled);
	if (hasRunTrigger && !roles.every(canRoleReceiveContextEvents)) {
		throw new HandlerError(
			'FORBIDDEN',
			'Only admins and context admins can trigger automations on test and recommendation runs.',
		);
	}
}

function assertCanManageAdminMode({
	actorRole,
	ownerRole,
	wasEnabled = false,
	enabled,
}: {
	actorRole: UserRole | null;
	ownerRole: UserRole | null;
	wasEnabled?: boolean;
	enabled: boolean;
}): void {
	if ((wasEnabled || enabled) && !canUseAdminAgent(actorRole)) {
		throw new HandlerError('FORBIDDEN', 'Only admins and context admins can manage admin-mode automations.');
	}
	if (enabled && !canUseAdminAgent(ownerRole)) {
		throw new HandlerError('FORBIDDEN', 'An admin-mode automation must be owned by an admin or context admin.');
	}
}

/**
 * Unscheduled automations used to be paused by turning their triggers off. Resuming one of them turns
 * its nao events back on, and its webhook only when it has no nao event.
 */
async function restoreTurnedOffTriggers(
	automation: AutomationWithSchedule,
	actorRole: UserRole | null,
): Promise<AutomationWithSchedule> {
	const eventTriggers = setEventTriggersEnabled(automation.eventTriggers, true);
	const webhookEnabled = Object.keys(eventTriggers).length === 0;
	const ownerRole = await projectQueries.getUserRoleInProject(automation.projectId, automation.userId);
	assertTriggers({ cron: '', webhookEnabled, eventTriggers }, [actorRole, ownerRole]);
	await automationQueries.setAutomationPaused(automation.id, false);
	await automationQueries.setAutomationEventTriggers(automation.id, { webhookEnabled, eventTriggers });
	return { ...automation, paused: false, enabled: true, webhookEnabled, eventTriggers };
}

function hasEnabledEventTrigger(eventTriggers: AutomationEventTriggers): boolean {
	return Object.values(eventTriggers).some((trigger) => trigger?.enabled);
}

function setEventTriggersEnabled(eventTriggers: AutomationEventTriggers, enabled: boolean): AutomationEventTriggers {
	return Object.fromEntries(
		Object.entries(eventTriggers).map(([eventType, trigger]) => [eventType, { ...trigger, enabled }]),
	);
}

function toAutomationColumns(fields: Omit<AutomationSettings, 'cron' | 'enabled' | 'title'>) {
	return {
		prompt: fields.prompt,
		scheduleDescription: fields.scheduleDescription || null,
		timezone: getServerTimezone(),
		adminMode: fields.adminMode,
		modelProvider: fields.modelProvider || null,
		modelId: fields.modelId || null,
		llmConfigId: fields.llmConfigId || null,
		mcpEnabled: fields.mcpEnabled,
		mcpServers: fields.mcpServers,
		integrations: fields.integrations,
		webhookEnabled: fields.webhookEnabled,
		eventTriggers: fields.eventTriggers,
	};
}

function getModelSelection({ modelProvider, modelId, llmConfigId }: NewAutomationSettings) {
	if (!modelProvider || !modelId) {
		return undefined;
	}
	return { provider: modelProvider, modelId, ...(llmConfigId && { llmConfigId }) };
}

async function removeAutomationSchedule(automationId: string): Promise<AutomationWithSchedule> {
	const current = await automationQueries.getAutomationById(automationId);
	if (current?.scheduledJobId) {
		await scheduledJobQueries.deleteJob(current.scheduledJobId);
		await automationQueries.linkAutomationJob(automationId, null);
	}
	const cleared = await automationQueries.getAutomationById(automationId);
	if (!cleared) {
		throw new Error(`Automation not found after scheduling: ${automationId}`);
	}
	return cleared;
}

function assertValidCron(cron: string): void {
	CronExpressionParser.parse(cron);
}

function getServerTimezone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
