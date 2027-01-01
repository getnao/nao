import { createContext, useCallback, useContext, useMemo } from 'react';
import { addStoryTab } from '@nao/shared/story-tabs';
import { useStoryBlockEdit } from './use-story-block-edit';
import type { StoryBlockEditParams } from './use-story-block-edit';

export interface StoryTabEditHandlers {
	/** Appends an empty tab to the story and saves a new version. Rejects if the save fails. */
	addTab: () => Promise<void>;
}

const StoryTabEditContext = createContext<StoryTabEditHandlers | null>(null);

export const useStoryTabEdit = () => useContext(StoryTabEditContext);

interface StoryTabEditProviderProps extends StoryBlockEditParams {
	enabled?: boolean;
	children: React.ReactNode;
}

export function StoryTabEditProvider({ enabled = true, children, ...story }: StoryTabEditProviderProps) {
	const { editCode } = useStoryBlockEdit(story);
	const addTab = useCallback(() => editCode((code) => addStoryTab(code)), [editCode]);
	const value = useMemo<StoryTabEditHandlers | null>(() => (enabled ? { addTab } : null), [enabled, addTab]);

	return <StoryTabEditContext.Provider value={value}>{children}</StoryTabEditContext.Provider>;
}
