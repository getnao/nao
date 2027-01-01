import { useCallback } from 'react';
import type { StoryViewMode } from '@/components/side-panel/story-viewer.types';

export function useStoryEditTransitions({
	viewMode,
	setViewMode,
	isDirty,
	isCodeValid,
	isSaving,
	requestExit,
}: {
	viewMode: StoryViewMode;
	setViewMode: (mode: StoryViewMode) => void;
	isDirty: boolean;
	isCodeValid: boolean;
	isSaving: boolean;
	requestExit: (action: () => void) => void;
}) {
	const requestViewMode = useCallback(
		(targetMode: StoryViewMode) => {
			if (targetMode === viewMode || isSaving) {
				return;
			}
			if (viewMode === 'code' && isDirty && !isCodeValid) {
				return;
			}
			setViewMode(targetMode);
		},
		[isCodeValid, isDirty, isSaving, setViewMode, viewMode],
	);

	const requestCancel = useCallback(() => {
		if (!isDirty) {
			setViewMode('preview');
			return;
		}
		requestExit(() => setViewMode('preview'));
	}, [isDirty, requestExit, setViewMode]);

	return {
		requestViewMode,
		requestCancel,
	};
}
