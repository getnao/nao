import type { AutomationDraft } from '@nao/shared/automation-draft';
import { isLlmProvider } from '@nao/shared/types';

import { env } from '../env';
import type { AutomationWithSchedule } from '../queries/automation.queries';
import * as automationQueries from '../queries/automation.queries';
import * as chatQueries from '../queries/chat.queries';
import { HandlerError } from '../utils/error';
import {
	type AutomationActor,
	type AutomationSettings,
	toAutomationSettings,
	updateAutomation,
} from './automation.service';
import { assertUserGroupFeature } from './user-group-feature-access.service';

const NEW_AUTOMATION_CHAT_TITLE = 'New automation';

type DraftField = Exclude<keyof AutomationSettings, 'enabled' | 'integrations'>;

/** Fields saved together, like a model and its config. */
const DRAFT_FIELD_GROUPS: DraftField[][] = [
	['title'],
	['prompt'],
	['cron', 'scheduleDescription'],
	['adminMode'],
	['modelProvider', 'modelId', 'llmConfigId'],
	['mcpEnabled', 'mcpServers'],
	['webhookEnabled'],
	['eventTriggers'],
];

const INTEGRATION_FIELD_GROUPS: (keyof AutomationSettings['integrations'])[][] = [['email'], ['slack'], ['github']];

interface AutomationEditorRequest {
	userId: string;
	projectId: string;
}

/** The automation an editing chat works on, as it was saved when the message was sent. */
export interface EditedAutomation {
	id: string;
	settings: AutomationSettings;
}

/** Opens the chat beside the form of an automation, or of a new one when there is no id. */
export async function startAutomationEditChat({
	userId,
	projectId,
	automationId,
	adminMode,
}: AutomationEditorRequest & { automationId?: string; adminMode?: boolean }): Promise<{ chatId: string }> {
	const automation = await assertCanEditAutomation({ userId, projectId, automationId: automationId ?? null });
	const title = automation?.title ?? NEW_AUTOMATION_CHAT_TITLE;
	const chat = await chatQueries.createForkedChat(
		{
			projectId,
			userId,
			title,
			forkMetadata: {
				type: chatQueries.AUTOMATION_EDIT_FORK_TYPE,
				id: automation?.id ?? '',
				title,
				authorName: '',
				automationEditAdminMode: adminMode,
			},
		},
		[],
	);
	return { chatId: chat.id };
}

/** The automation a message from an editing chat works on, or null for a new one, once the user may edit it. */
export async function resolveEditedAutomation({
	userId,
	projectId,
	chatId,
}: AutomationEditorRequest & { chatId: string | undefined }): Promise<EditedAutomation | null> {
	const automationId = await getEditedAutomationId(chatId);
	const automation = await assertCanEditAutomation({ userId, projectId, automationId });
	return automation && { id: automation.id, settings: toAutomationSettings(automation) };
}

/**
 * Saves the editor's draft like its save button does, leaving the automation enabled or paused as it is.
 * Only what the draft changed since `automation` is written: what was saved while the agent worked, like a
 * control the user changed in the form, is kept. Returns the draft as saved, which the next save compares against.
 */
export async function saveAutomationDraft(
	actor: AutomationActor,
	automation: EditedAutomation,
	draft: AutomationDraft,
): Promise<{ saved: AutomationWithSchedule; savedDraft: EditedAutomation }> {
	const current = await automationQueries.getAutomation(actor.projectId, actor.userId, automation.id, 'editor');
	if (!current) {
		throw new HandlerError('NOT_FOUND', `Automation not found: ${automation.id}`);
	}
	const draftSettings = toDraftSettings(draft, current.title);
	const settings = mergeDraftChanges(draftSettings, automation.settings, toAutomationSettings(current));
	const saved = await updateAutomation(actor, automation.id, settings);
	if (!saved) {
		throw new HandlerError('NOT_FOUND', `Automation not found: ${automation.id}`);
	}
	return { saved, savedDraft: { id: automation.id, settings: { ...draftSettings, enabled: saved.enabled } } };
}

async function getEditedAutomationId(chatId: string | undefined): Promise<string | null> {
	const forkMetadata = chatId ? await chatQueries.getForkMetadata(chatId) : null;
	if (forkMetadata?.type !== chatQueries.AUTOMATION_EDIT_FORK_TYPE) {
		throw new HandlerError('BAD_REQUEST', 'An automation can only be edited from its editing chat.');
	}
	return forkMetadata.id || null;
}

/** Existing automations are edited by their owner and editors; new ones need the automation creation feature. */
async function assertCanEditAutomation({
	userId,
	projectId,
	automationId,
}: AutomationEditorRequest & { automationId: string | null }) {
	if (!env.AUTOMATIONS_ENABLED) {
		throw new HandlerError('FORBIDDEN', 'Automations are disabled on this instance.');
	}
	if (!automationId) {
		await assertUserGroupFeature(projectId, userId, 'automationCreation');
		return null;
	}
	const automation = await automationQueries.getAutomation(projectId, userId, automationId, 'editor');
	if (!automation) {
		throw new HandlerError('NOT_FOUND', `Automation not found: ${automationId}`);
	}
	return automation;
}

function mergeDraftChanges(
	draft: Omit<AutomationSettings, 'enabled'>,
	sent: AutomationSettings,
	current: AutomationSettings,
): AutomationSettings {
	return {
		...mergeChangedFields(draft, sent, current, DRAFT_FIELD_GROUPS),
		integrations: mergeChangedFields(
			draft.integrations,
			sent.integrations,
			current.integrations,
			INTEGRATION_FIELD_GROUPS,
		),
		enabled: current.enabled,
	};
}

function mergeChangedFields<T extends object, K extends keyof T>(
	draft: Pick<T, K>,
	sent: T,
	current: T,
	fieldGroups: K[][],
): T {
	const merged = { ...current };
	for (const fields of fieldGroups) {
		if (fields.some((field) => JSON.stringify(draft[field]) !== JSON.stringify(sent[field]))) {
			fields.forEach((field) => {
				merged[field] = draft[field];
			});
		}
	}
	return merged;
}

/** Text is saved as written in the form, so the form matches the saved automation once it is refreshed. */
function toDraftSettings(draft: AutomationDraft, currentTitle: string): Omit<AutomationSettings, 'enabled'> {
	return {
		title: draft.title.trim() ? draft.title : currentTitle,
		prompt: draft.prompt,
		cron: draft.cron,
		scheduleDescription: draft.scheduleDescription || undefined,
		adminMode: draft.adminMode,
		...toModelSelection(draft),
		mcpEnabled: draft.mcpEnabled,
		mcpServers: draft.mcpServers,
		integrations: draft.integrations,
		webhookEnabled: draft.webhookEnabled,
		eventTriggers: draft.eventTriggers,
	};
}

/** Without a provider and model the automation runs on the project's default model. */
function toModelSelection({
	modelProvider,
	modelId,
	llmConfigId,
}: AutomationDraft): Pick<AutomationSettings, 'modelProvider' | 'modelId' | 'llmConfigId'> {
	if (!modelProvider || !modelId) {
		return {};
	}
	if (!isLlmProvider(modelProvider)) {
		throw new HandlerError('BAD_REQUEST', `Unknown LLM provider: ${modelProvider}`);
	}
	return { modelProvider, modelId, llmConfigId };
}
