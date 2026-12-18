import { arrayMove } from '@dnd-kit/sortable';
import { CHAT_PANEL_SECTIONS } from '@nao/shared/types';
import type { ChatPanelSection } from '@nao/shared/types';

export const CHAT_PANEL_SECTION_LABELS: Record<ChatPanelSection, string> = {
	stories: 'Stories',
	charts: 'Charts',
	queries: 'Queries',
	files: 'Files',
	mentions: 'Used in this chat',
	contextWindow: 'Context',
	budget: 'Budget',
};

/** Every section, the shown ones first in the order the user picked. */
export function orderChatPanelSections(shown: readonly ChatPanelSection[]): ChatPanelSection[] {
	return [...shown, ...CHAT_PANEL_SECTIONS.filter((section) => !shown.includes(section))];
}

/** The sections to show once `section` is toggled, laid out in `order`. */
export function toggleChatPanelSection(
	order: readonly ChatPanelSection[],
	shown: readonly ChatPanelSection[],
	section: ChatPanelSection,
	isShown: boolean,
): ChatPanelSection[] {
	return order.filter((option) => (option === section ? isShown : shown.includes(option)));
}

export function moveChatPanelSection(
	order: readonly ChatPanelSection[],
	section: ChatPanelSection,
	target: ChatPanelSection,
): ChatPanelSection[] {
	const fromIndex = order.indexOf(section);
	const toIndex = order.indexOf(target);
	if (fromIndex === -1 || toIndex === -1) {
		return [...order];
	}
	return arrayMove([...order], fromIndex, toIndex);
}
