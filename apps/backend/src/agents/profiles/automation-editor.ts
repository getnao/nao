import type { AutomationDraft } from '@nao/shared/automation-draft';
import type { UserRole } from '@nao/shared/types';

import { renderAutomationEditorPrompt } from '../../components/ai/automation-editor-prompt';
import type { EditedAutomation } from '../../services/automation-editor.service';
import { createAutomationEditorTools } from '../../services/automation-editor-tools';
import { getTools } from '../tools';
import { ADMIN_TOOLS, adminAgent } from './admin';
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
	const editorTools = createAutomationEditorTools({ draft, automation, canUseChatFeedback, userRole });
	return {
		source: 'automationEditor',
		tools: draft.adminMode
			? ({ agentSettings }) => getTools(agentSettings, editorTools, { builtinToolAllowlist: ADMIN_TOOLS })
			: analyticsToolsExcluding([], editorTools),
		...(draft.adminMode && {
			systemPrompt: adminAgent.systemPrompt,
			queriesAppDatabase: true,
		}),
		promptAppendix: renderAutomationEditorPrompt({ isSaved: automation !== null }),
	};
}
