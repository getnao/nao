import type { AutomationDraft } from '@nao/shared/automation-draft';
import type { UserRole } from '@nao/shared/types';

import { renderAdminSystemPrompt } from '../../components/ai/admin-system-prompt';
import { renderAutomationEditorPrompt } from '../../components/ai/automation-editor-prompt';
import type { EditedAutomation } from '../../services/automation-editor.service';
import { createAutomationEditorTools } from '../../services/automation-editor-tools';
import { getTools } from '../tools';
import { ADMIN_TOOLS } from './admin';
import { analyticsToolsExcluding } from './analytics';
import type { AgentProfile } from './types';

/** The analytics agent of the chat beside an automation's form, which it can read, change and save. */
export function automationEditorAgent({
	draft,
	adminMode,
	automation,
	canUseChatFeedback,
	userRole,
}: {
	draft: AutomationDraft;
	adminMode: boolean;
	automation: EditedAutomation | null;
	canUseChatFeedback: boolean;
	userRole: UserRole;
}): AgentProfile {
	const editorTools = createAutomationEditorTools({ draft, automation, canUseChatFeedback, userRole });
	const editorPrompt = renderAutomationEditorPrompt({ isSaved: automation !== null });

	return {
		source: 'automationEditor',
		tools: adminMode
			? ({ agentSettings }) => getTools(agentSettings, editorTools, { builtinToolAllowlist: ADMIN_TOOLS })
			: analyticsToolsExcluding([], editorTools),
		...(adminMode
			? {
					systemPrompt: ({ timezone }) => `${renderAdminSystemPrompt({ timezone })}\n\n${editorPrompt}`,
					queriesAppDatabase: true,
				}
			: {
					promptAppendix: editorPrompt,
				}),
	};
}
