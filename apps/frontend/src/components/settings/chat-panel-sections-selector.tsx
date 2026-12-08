import { ChevronDown } from 'lucide-react';
import { CHAT_PANEL_SECTIONS } from '@nao/shared/types';
import type { ChatPanelSection } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuCheckboxItem,
	DropdownMenuContent,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import { useLocale } from '@/contexts/locale.provider';

const SECTION_LABELS: Record<ChatPanelSection, string> = {
	stories: 'Stories',
	queries: 'Queries',
	files: 'Files',
	contextWindow: 'Context',
	budget: 'Budget',
};

export function ChatPanelSectionsSelector() {
	const { t } = useLocale();
	const [sections, setSections] = useChatPanelSections();

	const toggleSection = (section: ChatPanelSection, isShown: boolean) => {
		setSections(CHAT_PANEL_SECTIONS.filter((option) => (option === section ? isShown : sections.includes(option))));
	};

	return (
		<DropdownMenu>
			<DropdownMenuTrigger asChild>
				<Button variant='outline' size='sm' className='max-w-56 justify-between gap-2'>
					<span className='truncate'>{describeSections(sections, t)}</span>
					<ChevronDown className='size-3.5 shrink-0' />
				</Button>
			</DropdownMenuTrigger>
			<DropdownMenuContent align='end' className='w-48'>
				{CHAT_PANEL_SECTIONS.map((section) => (
					<DropdownMenuCheckboxItem
						key={section}
						checked={sections.includes(section)}
						onCheckedChange={(isShown) => toggleSection(section, isShown)}
						onSelect={(event) => event.preventDefault()}
					>
						{t(SECTION_LABELS[section])}
					</DropdownMenuCheckboxItem>
				))}
			</DropdownMenuContent>
		</DropdownMenu>
	);
}

function describeSections(sections: readonly ChatPanelSection[], t: (text: string) => string): string {
	if (sections.length === 0) {
		return t('Hidden');
	}
	return sections.map((section) => t(SECTION_LABELS[section])).join(', ');
}
