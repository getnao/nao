import { UPDATE_AUTOMATION_TOOL_NAME } from '@nao/shared/automation-draft';
import type { AutomationDraftUpdate, AutomationDraftUpdateResult } from '@nao/shared/automation-draft';
import type { HandledToolCalls } from '@/hooks/use-new-tool-outputs';

import { useNewToolOutputs } from '@/hooks/use-new-tool-outputs';

/** The changes already handed to the form, per conversation. */
export type HandledDraftUpdates = HandledToolCalls;

/** Hands each change the agent makes to the automation over to its form, once. */
export function useAutomationDraftUpdates({
	isResumed,
	handledUpdates,
	onUpdate,
}: {
	isResumed: boolean;
	handledUpdates: HandledDraftUpdates;
	onUpdate: (update: AutomationDraftUpdate) => void;
}) {
	useNewToolOutputs<AutomationDraftUpdateResult>({
		toolName: UPDATE_AUTOMATION_TOOL_NAME,
		isResumed,
		handledToolCalls: handledUpdates,
		onOutput: (output) => onUpdate(output.update),
	});
}
