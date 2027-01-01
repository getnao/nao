import type { AutomationDraft } from '@nao/shared/automation-draft';
import type { UserRole } from '@nao/shared/types';

import { renderAutomationEditorPrompt } from '../../components/ai/automation-editor-prompt';
import type { EditedAutomation } from '../../services/automation-editor.service';
import { createAutomationEditorTools } from '../../services/automation-editor-tools';
import { analyticsToolsExcluding } from './analytics';
import type { AgentProfile } from './types';

/** The analytics agent of the chat beside an automation's form, which it can read, change and save. */
export function automationEditorAgent({
	draft,
	automation,
	canUseChatFeedback,
	userRole,
}: {
	draft: AutomationDraft;
	automation: EditedAutomation | null;
	canUseChatFeedback: boolean;
	userRole: UserRole;
}): AgentProfile {
	return {
		source: 'automationEditor',
		tools: analyticsToolsExcluding(
			[],
			createAutomationEditorTools({ draft, automation, canUseChatFeedback, userRole }),
		),
		promptAppendix: renderAutomationEditorPrompt({ isSaved: automation !== null }),
	};
}
