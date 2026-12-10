import type { McpServerStatus } from '@nao/shared';
import {
	applyAutomationDraftUpdate,
	type AutomationDraft,
	type AutomationDraftUpdate,
	type AutomationDraftUpdateResult,
	listAutomationDraftUpdateFields,
	SAVE_AUTOMATION_TOOL_NAME,
	UPDATE_AUTOMATION_TOOL_NAME,
} from '@nao/shared/automation-draft';
import { formatSlackChannels, getSlackChannelsSaveError, parseSlackChannels } from '@nao/shared/slack-channels';
import {
	type AutomationEventTriggers,
	type AutomationFeedbackTrigger,
	type AutomationRunOutcomeTrigger,
	FEEDBACK_SOURCES,
	FEEDBACK_VOTES,
	RUN_OUTCOMES,
	type RunOutcome,
	type UserRole,
} from '@nao/shared/types';
import { CronExpressionParser } from 'cron-parser';
import { z } from 'zod/v4';

import * as automationQueries from '../queries/automation.queries';
import type { ToolContext } from '../types/tools';
import { createTool } from '../utils/tools';
import { toAutomationSettings } from './automation.service';
import { type EditedAutomation, saveAutomationDraft } from './automation-editor.service';
import { mcpService } from './mcp';

const UPCOMING_RUN_COUNT = 3;
const MAX_RUN_HISTORY = 20;

export interface UpdateAutomationOutput extends AutomationDraftUpdateResult {
	automation: AutomationSummary;
}

interface SaveAutomationOutput {
	automation: AutomationDescription;
}

interface AutomationSummary extends AutomationDescription {
	isSaved: boolean;
	mcp: AutomationMcpDefinition;
	missingBeforeSave: string[];
}

export interface AutomationDescription {
	title: string;
	prompt: string;
	schedule: ScheduleSummary | null;
	webhookEnabled: boolean;
	naoEvents: {
		feedback: Pick<AutomationFeedbackTrigger, 'votes' | 'sources'> | null;
		test_run: { outcomes: RunOutcome[] } | null;
		recommendation_run: { outcomes: RunOutcome[] } | null;
	};
	delivery: {
		email: { enabled: boolean; recipients: string[]; subject: string | null } | null;
		slack: { enabled: boolean; channels: string[] } | null;
		github: { enabled: boolean; repositories: string[] } | null;
	};
	model: string;
}

interface AutomationMcpDefinition {
	enabled: boolean;
	/** Without a selection, a run may use every MCP server its owner is granted. */
	selection: 'all granted servers' | 'selected servers';
	servers: McpServerDefinition[];
}

interface McpServerDefinition {
	name: string;
	status: McpServerAvailability;
	error?: string;
	/** Folder holding one OpenAPI spec per tool, with its input schema. */
	specFolder: string;
	tools: { name: string; description?: string }[];
}

type McpServerAvailability =
	| 'ready'
	| 'not_discovered'
	| 'disabled'
	| 'needs_user_connection'
	| 'error'
	| 'not_available';

interface ScheduleSummary {
	cron: string;
	description: string | null;
	timezone: string;
	upcomingRuns: string[];
}

const scheduleSchema = z.object({
	cron: z.string().trim().min(1).max(255).describe('A 5-field cron expression, in the schedule timezone.'),
	description: z
		.string()
		.trim()
		.min(1)
		.max(255)
		.describe('Short human label shown in the app, e.g. "Every Monday at 9am".'),
});

const runOutcomeTriggerSchema = z.object({
	enabled: z.boolean().describe('False removes the trigger.'),
	outcomes: z
		.array(z.enum(RUN_OUTCOMES))
		.min(1)
		.optional()
		.describe('Which run outcomes start the automation. Omit to keep the current ones.'),
});

export const updateAutomationInputSchema = z.object({
	title: z.string().trim().min(1).max(255).optional().describe('New title of the automation.'),
	prompt: z
		.string()
		.trim()
		.min(1)
		.max(40_000)
		.optional()
		.describe(
			'The complete new agent instructions. It replaces the whole prompt: rewrite it in full, keeping what should stay.',
		),
	schedule: scheduleSchema.optional().describe('Runs the automation on this schedule.'),
	remove_schedule: z.boolean().optional().describe('True to stop running the automation on a schedule.'),
	webhook_enabled: z.boolean().optional().describe('Whether a webhook call can trigger the automation.'),
	feedback_trigger: z
		.object({
			enabled: z.boolean().describe('False removes the feedback trigger.'),
			votes: z
				.array(z.enum(FEEDBACK_VOTES))
				.min(1)
				.optional()
				.describe('Which votes run the automation. Omit to keep the current ones.'),
			sources: z
				.array(z.enum(FEEDBACK_SOURCES))
				.min(1)
				.optional()
				.describe('Feedback on chat answers, on stories, or both. Omit to keep the current ones.'),
		})
		.optional()
		.describe(
			'Runs the automation each time a user gives a thumbs up or down; the run receives the vote, comment and rated chat answer or story.',
		),
	test_run_trigger: runOutcomeTriggerSchema
		.optional()
		.describe(
			'Runs the automation each time a scheduled test run ends; the run receives the outcome, the failed tests and a link to the run.',
		),
	recommendation_run_trigger: runOutcomeTriggerSchema
		.optional()
		.describe(
			'Runs the automation each time a context recommendations run ends; the run receives the outcome and the new recommendations.',
		),
	email: z
		.object({
			enabled: z.boolean(),
			recipients: z
				.array(z.string().trim())
				.max(100)
				.optional()
				.describe('Replaces the recipients. Omit to keep the current ones.'),
			subject: z.string().trim().max(255).optional(),
		})
		.optional()
		.describe('Email delivery of the run results.'),
	slack: z
		.object({
			enabled: z.boolean(),
			channels: z
				.array(z.string().trim())
				.max(50)
				.optional()
				.describe('Channel ids (C0123456789) or names (#channel-name). Omit to keep the current ones.'),
		})
		.optional()
		.describe('Slack delivery of the run results.'),
});

type UpdateAutomationInput = z.infer<typeof updateAutomationInputSchema>;

/**
 * Tools of a chat editing one automation. They work on the draft the editor sent with the message:
 * changes are applied to the editor's form, and saved when the user saves it or, once the automation exists,
 * when the agent saves it.
 */
export function createAutomationEditorTools({
	draft: initialDraft,
	automation,
	canUseChatFeedback,
	userRole,
}: {
	draft: AutomationDraft;
	automation: EditedAutomation | null;
	canUseChatFeedback: boolean;
	userRole: UserRole;
}): Record<string, unknown> {
	let draft = initialDraft;
	const summarize = async (context: ToolContext) => ({
		...summarizeAutomation(draft, automation !== null),
		mcp: await describeAutomationMcp(draft, context),
	});

	return {
		get_automation: createTool<Record<string, never>, AutomationSummary>({
			description:
				'Read the automation being edited, as it currently stands in the editor (including unsaved changes): title, prompt, triggers, deliveries, the MCP servers a run can use with their tools, and what is still missing before it can be saved.',
			inputSchema: z.object({}),
			execute: async (_input, context) => summarize(context),
		}),
		[UPDATE_AUTOMATION_TOOL_NAME]: createTool<UpdateAutomationInput, UpdateAutomationOutput>({
			description:
				'Change the automation being edited. Only pass the fields to change. The changes show up in the editor right away, unsaved.',
			inputSchema: updateAutomationInputSchema,
			execute: async (input, context) => {
				const update = buildAutomationDraftUpdate(draft, input, { canUseChatFeedback });
				draft = applyAutomationDraftUpdate(draft, update);
				return {
					changedFields: listAutomationDraftUpdateFields(update),
					update,
					automation: await summarize(context),
				};
			},
		}),
		...(automation && {
			get_automation_run_history: createRunHistoryTool(automation.id),
			[SAVE_AUTOMATION_TOOL_NAME]: createSaveTool(automation, userRole, () => draft),
		}),
	};
}

export function buildAutomationDraftUpdate(
	draft: AutomationDraft,
	input: UpdateAutomationInput,
	{ canUseChatFeedback }: { canUseChatFeedback: boolean } = { canUseChatFeedback: false },
): AutomationDraftUpdate {
	if (input.schedule && input.remove_schedule) {
		throw new Error('Pass either schedule or remove_schedule, not both.');
	}

	const update: AutomationDraftUpdate = {
		...(input.title !== undefined && { title: input.title }),
		...(input.prompt !== undefined && { prompt: input.prompt }),
		...(input.schedule && buildScheduleUpdate(input.schedule)),
		...(input.remove_schedule && { cron: '', scheduleDescription: '' }),
		...(input.webhook_enabled !== undefined && { webhookEnabled: input.webhook_enabled }),
		...(hasEventTriggerInput(input) && {
			eventTriggers: buildEventTriggersUpdate(draft, input, canUseChatFeedback),
		}),
		...buildIntegrationsUpdate(draft, input),
	};

	if (listAutomationDraftUpdateFields(update).length === 0) {
		throw new Error('Nothing to change: pass at least one field.');
	}
	return update;
}

function createRunHistoryTool(automationId: string) {
	return createTool({
		description:
			'Look up the latest runs of the automation being edited: status, errors, deliveries and what each run reported. Use it to understand why runs fail or to improve their results.',
		inputSchema: z.object({
			limit: z
				.number()
				.int()
				.min(1)
				.max(MAX_RUN_HISTORY)
				.default(5)
				.describe('How many of the most recent runs to return.'),
		}),
		execute: async ({ limit }) => ({
			runs: await automationQueries.getAutomationRunHistory(automationId, { limit }),
		}),
	});
}

function createSaveTool(automation: EditedAutomation, userRole: UserRole, getDraft: () => AutomationDraft) {
	let lastSaved = automation;
	return createTool<Record<string, never>, SaveAutomationOutput>({
		description:
			'Save the automation as it stands in the editor, with the changes made in this chat and those the user has not saved yet, so they take effect on the next runs.',
		inputSchema: z.object({}),
		execute: async (_input, context) => {
			const draft = getDraft();
			assertCanBeSaved(draft);
			const actor = { userId: context.userId, projectId: context.projectId, role: userRole };
			const { saved, savedDraft } = await saveAutomationDraft(actor, lastSaved, draft);
			lastSaved = savedDraft;
			return { automation: describeAutomation(toAutomationSettings(saved)) };
		},
	});
}

function buildScheduleUpdate(schedule: z.infer<typeof scheduleSchema>): AutomationDraftUpdate {
	assertValidCron(schedule.cron);
	return { cron: schedule.cron, scheduleDescription: schedule.description };
}

function hasEventTriggerInput(input: UpdateAutomationInput): boolean {
	return Boolean(input.feedback_trigger || input.test_run_trigger || input.recommendation_run_trigger);
}

/** Chat feedback, tests and recommendations are only open to the roles that manage the context. */
function buildEventTriggersUpdate(
	draft: AutomationDraft,
	input: UpdateAutomationInput,
	canUseContextEvents: boolean,
): AutomationEventTriggers {
	const { feedback, test_run, recommendation_run } = draft.eventTriggers;
	return {
		feedback: input.feedback_trigger
			? buildFeedbackTrigger(input.feedback_trigger, feedback, canUseContextEvents)
			: feedback,
		test_run: input.test_run_trigger
			? buildRunOutcomeTrigger(input.test_run_trigger, test_run, canUseContextEvents)
			: test_run,
		recommendation_run: input.recommendation_run_trigger
			? buildRunOutcomeTrigger(input.recommendation_run_trigger, recommendation_run, canUseContextEvents)
			: recommendation_run,
	};
}

function buildFeedbackTrigger(
	input: NonNullable<UpdateAutomationInput['feedback_trigger']>,
	current: AutomationFeedbackTrigger | undefined,
	canUseChatFeedback: boolean,
): AutomationFeedbackTrigger | undefined {
	if (!input.enabled) {
		return undefined;
	}
	const votes = input.votes ?? current?.votes ?? ['down'];
	const sources = input.sources ?? current?.sources ?? (canUseChatFeedback ? ['chat', 'story'] : ['story']);
	if (sources.includes('chat') && !canUseChatFeedback) {
		throw new Error(
			'Only admins and context admins can run automations on chat feedback: use sources ["story"] instead.',
		);
	}
	return { enabled: true, votes, sources };
}

function buildRunOutcomeTrigger(
	input: z.infer<typeof runOutcomeTriggerSchema>,
	current: AutomationRunOutcomeTrigger | undefined,
	canUseContextEvents: boolean,
): AutomationRunOutcomeTrigger | undefined {
	if (!input.enabled) {
		return undefined;
	}
	if (!canUseContextEvents) {
		throw new Error('Only admins and context admins can run automations on test and recommendation runs.');
	}
	return { enabled: true, outcomes: input.outcomes ?? current?.outcomes ?? ['failed'] };
}

function buildIntegrationsUpdate(draft: AutomationDraft, input: UpdateAutomationInput): AutomationDraftUpdate {
	if (!input.email && !input.slack) {
		return {};
	}
	return {
		integrations: {
			...(input.email && { email: buildEmailIntegration(draft, input.email) }),
			...(input.slack && { slack: buildSlackIntegration(draft, input.slack) }),
		},
	};
}

function buildEmailIntegration(
	draft: AutomationDraft,
	email: NonNullable<UpdateAutomationInput['email']>,
): NonNullable<AutomationDraft['integrations']['email']> {
	const current = draft.integrations.email;
	const recipients = email.recipients ?? current?.recipients ?? [];
	const subject = email.subject ?? current?.subject;
	if (email.enabled) {
		assertValidEmailRecipients(recipients);
	}
	return { enabled: email.enabled, recipients, ...(subject !== undefined && { subject }) };
}

function buildSlackIntegration(
	draft: AutomationDraft,
	slack: NonNullable<UpdateAutomationInput['slack']>,
): NonNullable<AutomationDraft['integrations']['slack']> {
	const channels = slack.channels ?? parseSlackChannels(draft.integrations.slack?.channelId ?? '');
	const error = slack.enabled ? getSlackChannelsSaveError(channels) : null;
	if (error) {
		throw new Error(error);
	}
	return { enabled: slack.enabled, channelId: formatSlackChannels(channels) };
}

function assertValidCron(cron: string): void {
	if (cron.split(/\s+/).length !== 5) {
		throw new Error(`"${cron}" is not a 5-field cron expression (minute hour day-of-month month day-of-week).`);
	}
	try {
		CronExpressionParser.parse(cron);
	} catch (error) {
		throw new Error(`"${cron}" is not a valid cron expression: ${(error as Error).message}`);
	}
}

function assertValidEmailRecipients(recipients: string[]): void {
	if (recipients.length === 0) {
		throw new Error('Email delivery needs at least one recipient.');
	}
	const invalidRecipients = recipients.filter((recipient) => !z.email().safeParse(recipient).success);
	if (invalidRecipients.length > 0) {
		throw new Error(`Invalid email recipients: ${invalidRecipients.join(', ')}.`);
	}
}

/** The checks of the editor's save button, so the agent saves no automation the user could not save. */
function assertCanBeSaved(draft: AutomationDraft): void {
	const missing = listMissingBeforeSave(draft);
	if (missing.length > 0) {
		throw new Error(`Add ${missing.join(' and ')} before saving.`);
	}
	const { email, slack } = draft.integrations;
	if (email?.enabled) {
		assertValidEmailRecipients(email.recipients);
	}
	const slackError = slack?.enabled ? getSlackChannelsSaveError(parseSlackChannels(slack.channelId)) : null;
	if (slackError) {
		throw new Error(slackError);
	}
}

function summarizeAutomation(draft: AutomationDraft, isSaved: boolean): Omit<AutomationSummary, 'mcp'> {
	return { isSaved, ...describeAutomation(draft), missingBeforeSave: listMissingBeforeSave(draft) };
}

export function describeAutomation(draft: AutomationDraft): AutomationDescription {
	const { email, slack, github } = draft.integrations;
	return {
		title: draft.title,
		prompt: draft.prompt,
		schedule: draft.cron ? summarizeSchedule(draft.cron, draft.scheduleDescription) : null,
		webhookEnabled: draft.webhookEnabled,
		naoEvents: {
			feedback: summarizeFeedbackTrigger(draft.eventTriggers.feedback),
			test_run: summarizeRunOutcomeTrigger(draft.eventTriggers.test_run),
			recommendation_run: summarizeRunOutcomeTrigger(draft.eventTriggers.recommendation_run),
		},
		delivery: {
			email: email
				? { enabled: email.enabled, recipients: email.recipients, subject: email.subject || null }
				: null,
			slack: slack ? { enabled: slack.enabled, channels: parseSlackChannels(slack.channelId) } : null,
			github: github ? { enabled: github.enabled, repositories: github.repositories } : null,
		},
		model: draft.modelProvider && draft.modelId ? `${draft.modelProvider}:${draft.modelId}` : 'project default',
	};
}

/** What a run of this automation can reach through MCP, as the user editing it is granted. */
async function describeAutomationMcp(draft: AutomationDraft, context: ToolContext): Promise<AutomationMcpDefinition> {
	const selection = draft.mcpServers ? 'selected servers' : 'all granted servers';
	if (!draft.mcpEnabled) {
		return { enabled: false, selection, servers: [] };
	}
	const statuses = await mcpService.getServersStatus(context.projectId, context.userId, context.mcpAccess);
	const statusByName = new Map(statuses.map((status) => [status.name, status]));
	const serverNames = draft.mcpServers ?? statuses.map((status) => status.name);
	return {
		enabled: true,
		selection,
		servers: serverNames.map((name) => describeMcpServer(name, statusByName.get(name))),
	};
}

function describeMcpServer(name: string, status: McpServerStatus | undefined): McpServerDefinition {
	if (!status) {
		return { name, status: 'not_available', specFolder: '', tools: [] };
	}
	return {
		name,
		status: getMcpServerAvailability(status),
		...(status.error && { error: status.error }),
		specFolder: status.specPath,
		tools: status.tools
			.filter((tool) => tool.enabled)
			.map((tool) => ({ name: tool.name, ...(tool.description && { description: tool.description }) })),
	};
}

function getMcpServerAvailability(status: McpServerStatus): McpServerAvailability {
	if (!status.enabled) {
		return 'disabled';
	}
	if (status.error) {
		return 'error';
	}
	if (status.oauth && !status.oauthConnected) {
		return 'needs_user_connection';
	}
	return status.discovered ? 'ready' : 'not_discovered';
}

function summarizeSchedule(cron: string, description: string | undefined): ScheduleSummary {
	const timezone = getScheduleTimezone();
	return { cron, description: description || null, timezone, upcomingRuns: listUpcomingRuns(cron, timezone) };
}

function listUpcomingRuns(cron: string, timezone: string): string[] {
	const format = new Intl.DateTimeFormat('en-US', { timeZone: timezone, dateStyle: 'full', timeStyle: 'short' });
	try {
		const interval = CronExpressionParser.parse(cron, { currentDate: new Date() });
		return interval.take(UPCOMING_RUN_COUNT).map((date) => format.format(date.toDate()));
	} catch {
		return [];
	}
}

function summarizeFeedbackTrigger(
	trigger: AutomationFeedbackTrigger | undefined,
): Pick<AutomationFeedbackTrigger, 'votes' | 'sources'> | null {
	return trigger?.enabled ? { votes: trigger.votes, sources: trigger.sources } : null;
}

function summarizeRunOutcomeTrigger(
	trigger: AutomationRunOutcomeTrigger | undefined,
): { outcomes: RunOutcome[] } | null {
	return trigger?.enabled ? { outcomes: trigger.outcomes } : null;
}

function listMissingBeforeSave(draft: AutomationDraft): string[] {
	const missing: string[] = [];
	if (!draft.prompt.trim()) {
		missing.push('agent instructions (prompt)');
	}
	const hasEventTrigger = Object.values(draft.eventTriggers).some((trigger) => trigger?.enabled);
	if (!draft.cron.trim() && !draft.webhookEnabled && !hasEventTrigger) {
		missing.push('a trigger: a schedule, the webhook or a nao event (feedback, test run, recommendation run)');
	}
	return missing;
}

/** Automations are scheduled in the timezone of the server, like the automation routes save them. */
function getScheduleTimezone(): string {
	return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC';
}
