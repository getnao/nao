import { closestCenter, DndContext, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import { SortableContext, useSortable, verticalListSortingStrategy } from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { GripVertical } from 'lucide-react';
import { useState } from 'react';
import type { DragEndEvent, Modifier } from '@dnd-kit/core';
import type { KeyboardEvent, PointerEvent, ReactNode } from 'react';
import type { ChatPanelSection } from '@nao/shared/types';
import {
	ContextMenu,
	ContextMenuCheckboxItem,
	ContextMenuContent,
	ContextMenuLabel,
	ContextMenuTrigger,
} from '@/components/ui/context-menu';
import { useChatPanelSections } from '@/hooks/use-user-preferences';
import {
	CHAT_PANEL_SECTION_LABELS,
	moveChatPanelSection,
	orderChatPanelSections,
	toggleChatPanelSection,
} from '@/lib/chat-panel-sections';
import { cn } from '@/lib/utils';

const DRAG_ACTIVATION_DISTANCE = 4;
const REORDER_KEY_OFFSETS: Record<string, number> = { ArrowUp: -1, ArrowDown: 1 };

interface ChatPanelSectionsMenuProps {
	children: ReactNode;
	onOpenChange?: (isOpen: boolean) => void;
}

/**
 * Right-clicking `children` lets the user pick the chat details sections and drag them into the order they want.
 * Alt+Up and Alt+Down move the focused section, since menus keep the keyboard on their items.
 */
export function ChatPanelSectionsMenu({ children, onOpenChange }: ChatPanelSectionsMenuProps) {
	return (
		<ContextMenu onOpenChange={onOpenChange}>
			<ContextMenuTrigger asChild>{children}</ContextMenuTrigger>
			<ContextMenuContent className='w-48'>
				<ContextMenuLabel>Show in chat details</ContextMenuLabel>
				<SortableSectionItems />
			</ContextMenuContent>
		</ContextMenu>
	);
}

/** Hidden sections keep their place while the menu is open, so they can be moved before being shown. */
function SortableSectionItems() {
	const [sections, setSections] = useChatPanelSections();
	const [order, setOrder] = useState(() => orderChatPanelSections(sections));
	const [isReordering, setIsReordering] = useState(false);
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: DRAG_ACTIVATION_DISTANCE } }),
	);

	const moveSection = (section: ChatPanelSection, target: ChatPanelSection) => {
		const nextOrder = moveChatPanelSection(order, section, target);
		setOrder(nextOrder);
		setSections(nextOrder.filter((option) => sections.includes(option)));
	};

	const handleDragEnd = ({ active, over }: DragEndEvent) => {
		setIsReordering(false);
		if (over && active.id !== over.id) {
			moveSection(active.id as ChatPanelSection, over.id as ChatPanelSection);
		}
	};

	const moveSectionByKey = (section: ChatPanelSection, event: KeyboardEvent) => {
		const offset = REORDER_KEY_OFFSETS[event.key];
		if (!event.altKey || !offset) {
			return;
		}
		event.preventDefault();
		const target = order[order.indexOf(section) + offset];
		if (target) {
			moveSection(section, target);
		}
	};

	return (
		<DndContext
			sensors={sensors}
			collisionDetection={closestCenter}
			modifiers={[lockToVerticalAxis]}
			onDragStart={() => setIsReordering(true)}
			onDragCancel={() => setIsReordering(false)}
			onDragEnd={handleDragEnd}
		>
			<SortableContext items={order} strategy={verticalListSortingStrategy}>
				{order.map((section) => (
					<SortableSectionItem
						key={section}
						section={section}
						isShown={sections.includes(section)}
						isReordering={isReordering}
						onToggle={(isShown) => setSections(toggleChatPanelSection(order, sections, section, isShown))}
						onKeyDown={(event) => moveSectionByKey(section, event)}
					/>
				))}
			</SortableContext>
		</DndContext>
	);
}

interface SortableSectionItemProps {
	section: ChatPanelSection;
	isShown: boolean;
	isReordering: boolean;
	onToggle: (isShown: boolean) => void;
	onKeyDown: (event: KeyboardEvent) => void;
}

function SortableSectionItem({ section, isShown, isReordering, onToggle, onKeyDown }: SortableSectionItemProps) {
	const label = CHAT_PANEL_SECTION_LABELS[section];
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: section,
	});

	/** A drag released over a menu item must not toggle it. */
	const ignorePointerUpWhileReordering = (event: PointerEvent) => {
		if (isReordering) {
			event.preventDefault();
		}
	};

	return (
		<div
			ref={setNodeRef}
			style={{ transform: CSS.Translate.toString(transform), transition }}
			className={cn('flex items-center rounded-sm', isDragging && 'relative z-10 bg-background shadow-md')}
		>
			<button
				ref={setActivatorNodeRef}
				type='button'
				aria-label={`Reorder ${label}`}
				className='flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-sm text-muted-foreground/60 hover:text-foreground active:cursor-grabbing'
				{...attributes}
				{...listeners}
			>
				<GripVertical className='size-3.5' />
			</button>
			<ContextMenuCheckboxItem
				className='min-w-0 flex-1 pl-1'
				checked={isShown}
				onCheckedChange={onToggle}
				onSelect={(event) => event.preventDefault()}
				onPointerUp={ignorePointerUpWhileReordering}
				onKeyDown={onKeyDown}
				aria-keyshortcuts='Alt+ArrowUp Alt+ArrowDown'
			>
				{label}
			</ContextMenuCheckboxItem>
		</div>
	);
}

const lockToVerticalAxis: Modifier = ({ transform }) => ({ ...transform, x: 0 });
