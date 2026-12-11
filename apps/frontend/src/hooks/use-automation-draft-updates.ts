import { SAVE_AUTOMATION_TOOL_NAME, UPDATE_AUTOMATION_TOOL_NAME } from '@nao/shared/automation-draft';
import type { AutomationDraftUpdate, AutomationDraftUpdateResult } from '@nao/shared/automation-draft';
import type { HandledToolCalls } from '@/hooks/use-new-tool-outputs';

import { useNewToolOutputs } from '@/hooks/use-new-tool-outputs';

/** The changes and saves already handed to the form, per conversation. */
export type HandledDraftUpdates = { updates: HandledToolCalls; saves: HandledToolCalls };

/** Hands each change the agent makes to the automation over to its form, and reports each save, once. */
export function useAutomationDraftUpdates({
	isResumed,
	handledUpdates,
	onUpdate,
	onSave,
}: {
	isResumed: boolean;
	handledUpdates: HandledDraftUpdates;
	onUpdate: (update: AutomationDraftUpdate) => void;
	onSave: () => void;
}) {
	useNewToolOutputs<AutomationDraftUpdateResult>({
		toolName: UPDATE_AUTOMATION_TOOL_NAME,
		isResumed,
		handledToolCalls: handledUpdates.updates,
		onOutput: (output) => onUpdate(output.update),
	});
	useNewToolOutputs({
		toolName: SAVE_AUTOMATION_TOOL_NAME,
		isResumed,
		handledToolCalls: handledUpdates.saves,
		onOutput: onSave,
	});
}
