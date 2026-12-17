import { createContext, useCallback, useContext, useMemo } from 'react';
import { buildStoryTableBlock } from '@nao/shared';
import { useStoryBlockEdit } from './use-story-block-edit';
import type { StoryTableBlockInput } from '@nao/shared';

export interface StoryTableEditHandlers {
	/**
	 * Persists new table formatting by replacing `rawTag` (the original `<table ... />`
	 * tag) in the story's markdown and saving a new version. Rejects if the save fails.
	 */
	saveTable: (rawTag: string, config: StoryTableBlockInput) => Promise<void>;
	/** Whether a save is currently in flight. */
	isSaving: boolean;
}

const StoryTableEditContext = createContext<StoryTableEditHandlers | null>(null);

export const useStoryTableEdit = () => useContext(StoryTableEditContext);

interface StoryTableEditProviderProps {
	storyId?: string;
	chatId: string;
	storySlug: string;
	storyTitle: string;
	storyCode: string;
	storyVersion?: number;
	enabled?: boolean;
	children: React.ReactNode;
}

/**
 * Provides a `saveTable` handler that table embeds inside a story can call to
 * persist conditional-formatting edits back to the story via `story.createVersion`.
 */
export function StoryTableEditProvider({
	storyId,
	chatId,
	storySlug,
	storyTitle,
	storyCode,
	storyVersion,
	enabled = true,
	children,
}: StoryTableEditProviderProps) {
	const { replaceBlock, isSaving } = useStoryBlockEdit({
		storyId,
		chatId,
		storySlug,
		storyTitle,
		storyCode,
		storyVersion,
	});

	const saveTable = useCallback(
		(rawTag: string, config: StoryTableBlockInput) => replaceBlock(rawTag, buildStoryTableBlock(config)),
		[replaceBlock],
	);

	const value = useMemo<StoryTableEditHandlers | null>(
		() => (enabled ? { saveTable, isSaving } : null),
		[enabled, saveTable, isSaving],
	);

	return <StoryTableEditContext.Provider value={value}>{children}</StoryTableEditContext.Provider>;
}
