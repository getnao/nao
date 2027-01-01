import { ChevronDown } from 'lucide-react';
import { useState } from 'react';
import type { ChatPanelSection } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import { CHAT_PANEL_SECTION_LABELS, orderChatPanelSections, toggleChatPanelSection } from '@/lib/chat-panel-sections';

export function ChatPanelSectionsSelector() {
	const [sections] = useChatPanelSections();

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant='outline' size='sm' className='max-w-56 justify-between gap-2'>
					<span className='truncate'>{describeSections(sections)}</span>
					<ChevronDown className='size-3.5 shrink-0' />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-48'>
				<SectionCheckboxItems />
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

/** Keeps the order the menu opened with, so a toggled section does not jump under the cursor. */
function SectionCheckboxItems() {
	const [sections, setSections] = useChatPanelSections();
	const [order] = useState(() => orderChatPanelSections(sections));

	return order.map((section) => (
		<DropdownMenuCheckboxItem
			key={section}
			checked={sections.includes(section)}
			onCheckedChange={(isShown) => setSections(toggleChatPanelSection(order, sections, section, isShown))}
			onSelect={(event) => event.preventDefault()}
		>
			{CHAT_PANEL_SECTION_LABELS[section]}
		</DropdownMenuCheckboxItem>
	));
}

function describeSections(sections: readonly ChatPanelSection[]): string {
	if (sections.length === 0) {
		return 'Hidden';
	}
	return sections.map((section) => CHAT_PANEL_SECTION_LABELS[section]).join(', ');
}
