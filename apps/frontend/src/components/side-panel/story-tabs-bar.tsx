import { Fragment, useCallback, useEffect, useRef, useState } from 'react';
import { Plus, X } from 'lucide-react';
import { FIRST_STORY_TAB_TITLE } from '@nao/shared/story-tabs';
import { getStoryBlockDragOrigin, hasStoryBlockDrag, STORY_TAB_DRAG_TYPE } from './story-editor-drag-context';
import type { DragOrigin } from './story-block-selection';
import type { DragEvent, KeyboardEvent } from 'react';

import { Dialog, DialogClose, DialogContent, DialogHeader, DialogTitle, DialogTrigger } from '@/components/ui/dialog';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export interface StoryTabsExternalDrop {
	onDrop: (origin: DragOrigin, destinationTabIndex: number) => void;
	onTargetActivate: () => void;
}

interface StoryTabsBarProps {
	tabs: Array<{ title: string }>;
	activeIndex: number;
	onSelect: (index: number) => void;
	editable?: {
		onRename: (index: number, title: string) => void;
		onDelete: (index: number) => void;
		onMove: (fromIndex: number, toIndex: number) => void;
	};
	/** Adds a tab. Without tabs, a virtual first tab shows the story can be split into tabs. */
	onAdd?: () => void;
	externalDrop?: StoryTabsExternalDrop;
	/** Draws the add button with no action, for previews of a story's tab bar. */
	showAddTab?: boolean;
	containerClassName?: string;
	contentClassName?: string;
}

export function StoryTabsBar({
	tabs,
	activeIndex,
	onSelect,
	editable,
	onAdd,
	externalDrop,
	showAddTab,
	containerClassName,
	contentClassName,
}: StoryTabsBarProps) {
	const [editingIndex, setEditingIndex] = useState<number | null>(null);
	const [editingTitle, setEditingTitle] = useState('');
	const [draggingIndex, setDraggingIndex] = useState<number | null>(null);
	const [dropSlot, setDropSlot] = useState<number | null>(null);
	const [externalDropIndex, setExternalDropIndex] = useState<number | null>(null);
	const dragIndexRef = useRef<number | null>(null);
	const dropSlotRef = useRef<number | null>(null);

	const clearDragState = useCallback(() => {
		dragIndexRef.current = null;
		dropSlotRef.current = null;
		setDraggingIndex(null);
		setDropSlot(null);
		setExternalDropIndex(null);
	}, []);
	const clearExternalDropState = useCallback(() => {
		setExternalDropIndex(null);
	}, []);

	useEffect(() => {
		document.addEventListener('dragend', clearDragState, true);
		document.addEventListener('drop', clearExternalDropState, true);
		document.addEventListener('drop', clearDragState);
		return () => {
			document.removeEventListener('dragend', clearDragState, true);
			document.removeEventListener('drop', clearExternalDropState, true);
			document.removeEventListener('drop', clearDragState);
		};
	}, [clearDragState, clearExternalDropState]);

	const startRenaming = (index: number) => {
		setEditingIndex(index);
		setEditingTitle(tabs[index].title);
	};

	const finishRenaming = () => {
		if (editingIndex === null) {
			return;
		}
		const title = editingTitle.trim();
		if (title && title !== tabs[editingIndex].title) {
			editable?.onRename(editingIndex, title);
		}
		setEditingIndex(null);
	};

	const handleRenameKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
		if (event.key === 'Enter') {
			event.preventDefault();
			finishRenaming();
		} else if (event.key === 'Escape') {
			event.preventDefault();
			setEditingIndex(null);
		}
	};

	const handleDragStart = (event: DragEvent<HTMLDivElement>, index: number) => {
		dragIndexRef.current = index;
		setDraggingIndex(index);
		event.dataTransfer.effectAllowed = 'move';
		event.dataTransfer.setData(STORY_TAB_DRAG_TYPE, String(index));
		event.dataTransfer.setData('text/plain', String(index));
	};

	const handleDragOver = (event: DragEvent<HTMLDivElement>, index: number) => {
		if (event.dataTransfer.types.includes(STORY_TAB_DRAG_TYPE)) {
			if (!editable || dragIndexRef.current === null) {
				return;
			}

			event.preventDefault();
			event.dataTransfer.dropEffect = 'move';
			setExternalDropIndex(null);
			const bounds = event.currentTarget.getBoundingClientRect();
			const slot = event.clientX < bounds.left + bounds.width / 2 ? index : index + 1;
			dropSlotRef.current = slot;
			setDropSlot(slot);
			return;
		}

		if (!externalDrop || index === activeIndex || !hasStoryBlockDrag(event.dataTransfer)) {
			return;
		}
		event.preventDefault();
		event.stopPropagation();
		event.dataTransfer.dropEffect = 'move';
		externalDrop.onTargetActivate();
		setExternalDropIndex(index);
	};

	const handleDrop = (event: DragEvent<HTMLDivElement>) => {
		if (!event.dataTransfer.types.includes(STORY_TAB_DRAG_TYPE)) {
			return;
		}
		event.preventDefault();
		const fromIndex = dragIndexRef.current;
		const slot = dropSlotRef.current;
		if (fromIndex !== null && slot !== null) {
			const toIndex = slot > fromIndex ? slot - 1 : slot;
			if (toIndex !== fromIndex) {
				editable?.onMove(fromIndex, toIndex);
			}
		}
		clearDragState();
	};

	const handleExternalDrop = (event: DragEvent<HTMLDivElement>, index: number) => {
		if (!externalDrop || index === activeIndex || !hasStoryBlockDrag(event.dataTransfer)) {
			return;
		}

		event.preventDefault();
		externalDrop.onTargetActivate();
		const origin = getStoryBlockDragOrigin(event.dataTransfer);
		if (origin) {
			externalDrop.onDrop(origin, index);
		}
		clearDragState();
	};

	return (
		<div
			className={cn('nao-story-tabs relative w-full', containerClassName ?? 'bg-muted/30')}
			onDrop={handleDrop}
			onDragLeave={(event) => {
				if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
					clearDragState();
				}
			}}
		>
			<div className='nao-story-tabs__rule pointer-events-none absolute inset-x-0 bottom-0 h-px bg-border' />
			<div
				className={cn(
					'flex min-h-10 items-end gap-1 overflow-x-auto pt-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
					contentClassName,
				)}
			>
				{tabs.length === 0 && <VirtualFirstTab />}
				{tabs.map((tab, index) => (
					<Fragment key={`${index}-${tab.title}`}>
						{dropSlot === index && (
							<div className='pointer-events-none h-9 w-[3px] shrink-0 self-center rounded-full bg-primary shadow-[0_0_6px] shadow-primary/40' />
						)}
						<div
							draggable={Boolean(editable) && editingIndex !== index}
							onDragStart={(event) => handleDragStart(event, index)}
							onDragEnd={clearDragState}
							onDragOver={(event) => handleDragOver(event, index)}
							onDrop={(event) => handleExternalDrop(event, index)}
							onDragLeave={(event) => {
								if (!event.currentTarget.contains(event.relatedTarget as Node | null)) {
									setExternalDropIndex((current) => (current === index ? null : current));
								}
							}}
							data-story-block-drop-target={externalDropIndex === index ? '' : undefined}
							className={cn(
								'nao-story-tabs__tab group/tab flex h-9 shrink-0 cursor-pointer items-center rounded-t-md border border-transparent transition-[color,background-color,transform,opacity]',
								index === activeIndex
									? 'relative z-10 border-border border-b-0 bg-background text-foreground'
									: 'text-muted-foreground hover:bg-background/50 hover:text-foreground',
								draggingIndex === index && 'scale-95 opacity-40',
								externalDropIndex === index &&
									'border-primary bg-primary/10 text-foreground ring-2 ring-primary/30',
							)}
						>
							{editingIndex === index ? (
								<Input
									autoFocus
									value={editingTitle}
									onChange={(event) => setEditingTitle(event.target.value)}
									onBlur={finishRenaming}
									onKeyDown={handleRenameKeyDown}
									className='mx-1 h-7 w-32 px-2 text-sm'
								/>
							) : (
								<button
									type='button'
									onClick={() => onSelect(index)}
									onDoubleClick={() => editable && startRenaming(index)}
									className={cn(
										'nao-story-tab h-full max-w-48 cursor-pointer truncate pl-3 text-sm font-medium outline-none',
										editable ? 'pr-1' : 'pr-3',
									)}
								>
									{tab.title || 'Untitled'}
								</button>
							)}

							{editable && editingIndex !== index && (
								<div className='mr-1 flex items-center opacity-0 transition-opacity group-hover/tab:opacity-100 group-focus-within/tab:opacity-100'>
									<Dialog>
										<DialogTrigger asChild>
											<Button
												type='button'
												variant='ghost'
												size='icon-xs'
												aria-label={`Delete ${tab.title || 'tab'}`}
											>
												<X />
											</Button>
										</DialogTrigger>
										<DialogContent>
											<DialogHeader>
												<DialogTitle>Delete this tab?</DialogTitle>
											</DialogHeader>
											<p className='text-sm text-muted-foreground'>
												The tab and all of its content will be removed.
											</p>
											<div className='flex justify-end gap-2'>
												<DialogClose asChild>
													<Button variant='outline' className='rounded-full border'>
														Cancel
													</Button>
												</DialogClose>
												<DialogClose asChild>
													<Button
														variant='destructive'
														className='rounded-full'
														onClick={() => editable.onDelete(index)}
													>
														Delete
													</Button>
												</DialogClose>
											</div>
										</DialogContent>
									</Dialog>
								</div>
							)}
						</div>
					</Fragment>
				))}

				{dropSlot === tabs.length && (
					<div className='pointer-events-none h-9 w-[3px] shrink-0 self-center rounded-full bg-primary shadow-[0_0_6px] shadow-primary/40' />
				)}

				{(onAdd || showAddTab) && <AddTabButton onAdd={onAdd} explainsSplit={tabs.length === 0} />}
			</div>
		</div>
	);
}

function VirtualFirstTab() {
	return (
		<div className='nao-story-tabs__tab relative z-10 flex h-9 shrink-0 items-center rounded-t-md border border-b-0 border-dashed border-border bg-[var(--story-virtual-tab-bg,var(--background))] text-muted-foreground'>
			<span className='nao-story-tab px-3 text-sm font-medium'>{FIRST_STORY_TAB_TITLE}</span>
		</div>
	);
}

function AddTabButton({ onAdd, explainsSplit }: { onAdd?: () => void; explainsSplit: boolean }) {
	const button = (
		<button
			type='button'
			aria-label='Add tab'
			aria-hidden={onAdd ? undefined : true}
			tabIndex={onAdd ? undefined : -1}
			onClick={onAdd}
			className={cn(
				'flex h-9 shrink-0 items-center rounded-t-md border border-transparent px-2.5 text-muted-foreground outline-none transition-[color,background-color] hover:bg-background/50 hover:text-foreground focus-visible:bg-background/50 focus-visible:text-foreground',
				onAdd ? 'cursor-pointer' : 'cursor-default',
			)}
		>
			<Plus className='size-4' />
		</button>
	);

	if (!onAdd) {
		return button;
	}

	return (
		<SimpleTooltip
			side='bottom'
			align='start'
			content={
				explainsSplit ? (
					<>
						<p className='font-medium'>Split this story into tabs</p>
						<p className='text-muted-foreground'>
							Your current content stays in “{FIRST_STORY_TAB_TITLE}” and a new empty tab is added.
						</p>
					</>
				) : (
					'Add tab'
				)
			}
		>
			{button}
		</SimpleTooltip>
	);
}
