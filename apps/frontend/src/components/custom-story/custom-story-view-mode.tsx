import { Code, Eye, Save, SquareMousePointer } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { IconSegmentedToggleOption } from '@/components/ui/icon-segmented-toggle';
import { Button } from '@/components/ui/button';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { IconSegmentedToggle } from '@/components/ui/icon-segmented-toggle';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

export type CustomStoryViewMode = 'app' | 'files';

export interface CustomStoryUnsavedFiles {
	count: number;
	onSave: () => void;
	onDiscard: () => void;
	isSaving?: boolean;
	canSave?: boolean;
	saveError?: string | null;
}

export interface CustomStoryViewModeControls {
	viewMode: CustomStoryViewMode;
	onViewModeChange: (mode: CustomStoryViewMode) => void;
	elementSelection?: CustomStoryElementSelection;
	unsavedFiles?: CustomStoryUnsavedFiles;
}

export interface CustomStoryElementSelection {
	isSelecting: boolean;
	onSelectingChange: (isSelecting: boolean) => void;
	/** Keeps the button in the header, so the icons beside it do not move when selecting is unavailable. */
	disabled?: boolean;
}

export const CUSTOM_STORY_VIEW_MODES: readonly IconSegmentedToggleOption<CustomStoryViewMode>[] = [
	{ value: 'app', label: 'App', icon: Eye },
	{ value: 'files', label: 'Files', icon: Code },
];

export function isCustomStoryViewMode(mode: string): mode is CustomStoryViewMode {
	return CUSTOM_STORY_VIEW_MODES.some((entry) => entry.value === mode);
}

export function CustomStoryViewModeToggle({ viewMode, onViewModeChange }: CustomStoryViewModeControls) {
	return <IconSegmentedToggle options={CUSTOM_STORY_VIEW_MODES} value={viewMode} onValueChange={onViewModeChange} />;
}

export function CustomStoryUnsavedFilesBar({ unsavedFiles }: { unsavedFiles: CustomStoryUnsavedFiles }) {
	const { count, onSave, onDiscard, isSaving = false, canSave = true, saveError } = unsavedFiles;
	return (
		<div className='flex items-center justify-between gap-3 border-b bg-muted/40 px-4 py-2 md:px-6'>
			{saveError ? (
				<span className='text-xs text-destructive'>{saveError}</span>
			) : (
				<span className='text-xs text-muted-foreground'>
					{count} unsaved {count === 1 ? 'file' : 'files'}
				</span>
			)}
			<div className='flex items-center gap-2'>
				<Button variant='outline' size='sm' onClick={onDiscard} disabled={isSaving}>
					Discard
				</Button>
				<Button
					variant='primary-gradient'
					size='sm'
					onClick={onSave}
					disabled={!canSave || count === 0 || isSaving}
					isLoading={isSaving}
					className='gap-1.5'
				>
					<Save className='size-3' strokeWidth={2.25} />
					<span>Save & publish</span>
				</Button>
			</div>
		</div>
	);
}

/** Only on the app view, and only when the story's host takes questions about its elements. */
export function CustomStoryElementSelectionToggle({ viewMode, elementSelection }: CustomStoryViewModeControls) {
	if (!elementSelection || viewMode !== 'app') {
		return null;
	}
	return <ElementSelectionToggle {...elementSelection} />;
}

export function ElementSelectionToggle({
	isSelecting,
	onSelectingChange,
	disabled = false,
}: CustomStoryElementSelection) {
	const label = describeElementSelection(isSelecting);
	return (
		<Tooltip>
			<TooltipTrigger asChild>
				<Button
					variant='ghost'
					size='icon-sm'
					className={cn('hover:rounded-full', isSelecting && 'rounded-full bg-accent text-primary')}
					onClick={() => onSelectingChange(!isSelecting)}
					disabled={disabled}
					aria-label={label}
					aria-pressed={isSelecting}
				>
					<SquareMousePointer className='size-3.5' strokeWidth={2.25} />
				</Button>
			</TooltipTrigger>
			<TooltipContent>{label}</TooltipContent>
		</Tooltip>
	);
}

export function ElementSelectionMenuItem({
	isSelecting,
	onSelectingChange,
	disabled = false,
}: CustomStoryElementSelection) {
	return (
		<DropdownMenuItem onSelect={() => onSelectingChange(!isSelecting)} disabled={disabled}>
			<SquareMousePointer className={cn(isSelecting && 'text-primary')} strokeWidth={2.25} />
			<span>{describeElementSelection(isSelecting)}</span>
		</DropdownMenuItem>
	);
}

function describeElementSelection(isSelecting: boolean) {
	return isSelecting ? 'Stop selecting elements' : 'Select an element to ask about';
}

interface CustomStoryViewLayersProps {
	viewMode: CustomStoryViewMode;
	app: ReactNode;
	files: ReactNode;
}

export function CustomStoryViewLayers({ viewMode, app, files }: CustomStoryViewLayersProps) {
	const [hasOpenedFiles, setHasOpenedFiles] = useState(viewMode === 'files');
	if (viewMode === 'files' && !hasOpenedFiles) {
		setHasOpenedFiles(true);
	}
	return (
		<div className='relative min-h-0 flex-1'>
			<div
				className={cn('absolute inset-0 flex flex-col', viewMode === 'files' && 'invisible')}
				aria-hidden={viewMode === 'files'}
			>
				{app}
			</div>
			{hasOpenedFiles && (
				<div
					className={cn('absolute inset-0 bg-background', viewMode !== 'files' && 'invisible')}
					aria-hidden={viewMode !== 'files'}
				>
					{files}
				</div>
			)}
		</div>
	);
}
