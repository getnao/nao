import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useEffect, useMemo, useRef, useState } from 'react';
import type { StoryApp } from '@nao/shared/story-app';

import type { CustomStoryUnsavedFiles } from '@/components/custom-story/custom-story-view-mode';
import type { CustomStoryFileSource } from '@/components/custom-story/story-data-options';
import type { StorySaveResult } from '@/lib/story-save';
import { useDebouncedValue } from '@/hooks/use-debounced-value';
import { trpc } from '@/main';

const PREVIEW_DEBOUNCE_MS = 400;

export function useCustomStoryFileEdits(source: CustomStoryFileSource, versionNumber: number) {
	const queryClient = useQueryClient();
	const [drafts, setDrafts] = useState<Record<string, string>>({});
	const [buildErrors, setBuildErrors] = useState<string[]>([]);
	const [livePreviewErrors, setLivePreviewErrors] = useState<string[]>([]);
	const [lastGoodPreview, setLastGoodPreview] = useState<CustomStoryDraftPreview | null>(null);
	const [previewedPaths, setPreviewedPaths] = useState('');
	const [previewStamp, setPreviewStamp] = useState(0);
	const saveMutation = useMutation(trpc.story.saveCustomStoryFiles.mutationOptions());
	const previewMutation = useMutation(trpc.story.previewCustomStoryFiles.mutationOptions());
	const chatId = ownerChatId(source);
	const files = useMemo(() => Object.entries(drafts).map(([path, content]) => ({ path, content })), [drafts]);
	const hasChanges = files.length > 0;
	const debouncedFiles = useDebouncedValue(files, PREVIEW_DEBOUNCE_MS);
	const isDebouncingPreview = hasChanges && files !== debouncedFiles;
	const { mutateAsync: previewFiles, isPending: isPreviewing, reset: resetPreview } = previewMutation;
	const previewFilesRef = useRef(previewFiles);
	previewFilesRef.current = previewFiles;

	useEffect(() => {
		if (!hasChanges || chatId === null || versionNumber <= 0 || debouncedFiles.length === 0) {
			return;
		}
		let cancelled = false;
		const storySlug = source.storySlug;
		setLivePreviewErrors([]);
		void (async () => {
			try {
				const result = await previewFilesRef.current({
					chatId,
					storySlug,
					versionNumber,
					files: debouncedFiles,
				});
				if (cancelled) {
					return;
				}
				if (result.success) {
					setLastGoodPreview(result);
					setPreviewedPaths(draftPathKey(debouncedFiles));
					setPreviewStamp((current) => current + 1);
					setBuildErrors([]);
					setLivePreviewErrors([]);
					return;
				}
				setLivePreviewErrors(result.buildErrors);
			} catch (error) {
				if (!cancelled) {
					setLivePreviewErrors([error instanceof Error ? error.message : 'Could not preview these changes.']);
				}
			}
		})();
		return () => {
			cancelled = true;
		};
	}, [chatId, debouncedFiles, hasChanges, source.storySlug, versionNumber]);

	useEffect(() => {
		if (!hasChanges) {
			setLastGoodPreview(null);
			setPreviewedPaths('');
			setPreviewStamp(0);
			setLivePreviewErrors([]);
		}
	}, [hasChanges]);

	useEffect(() => {
		setDrafts({});
		setBuildErrors([]);
		setLivePreviewErrors([]);
		setLastGoodPreview(null);
		setPreviewedPaths('');
		setPreviewStamp(0);
	}, [chatId, source.storySlug, versionNumber]);

	const setDraft = (path: string, content: string, original: string) => {
		setBuildErrors([]);
		setDrafts((current) => {
			const next = { ...current };
			if (content === original) {
				delete next[path];
			} else {
				next[path] = content;
			}
			return next;
		});
	};

	const save = async (): Promise<StorySaveResult> => {
		if (!chatId) {
			return 'unavailable';
		}
		try {
			const { storySlug } = source;
			const result = await saveMutation.mutateAsync({ chatId, storySlug, versionNumber, files });
			if (!result.success) {
				setBuildErrors(result.buildErrors);
				return 'failed';
			}
			setDrafts({});
			setBuildErrors([]);
			setLivePreviewErrors([]);
			setLastGoodPreview(null);
			setPreviewedPaths('');
			setPreviewStamp(0);
			resetPreview();
			await Promise.all([
				queryClient.invalidateQueries({ queryKey: trpc.story.listVersions.queryKey({ chatId, storySlug }) }),
				queryClient.invalidateQueries({
					queryKey: trpc.story.getCustomVersion.queryKey({ chatId, storySlug }),
				}),
			]);
			return 'saved';
		} catch {
			return 'failed';
		}
	};

	const discard = () => {
		setDrafts({});
		setBuildErrors([]);
		setLivePreviewErrors([]);
		setLastGoodPreview(null);
		setPreviewedPaths('');
		setPreviewStamp(0);
		saveMutation.reset();
		resetPreview();
	};

	return {
		drafts,
		setDraft,
		save,
		discard,
		buildErrors: buildErrors.length > 0 ? buildErrors : hasChanges ? livePreviewErrors : [],
		saveError: saveMutation.error,
		isSaving: saveMutation.isPending,
		isSavable: chatId !== null,
		hasChanges,
		changedCount: files.length,
		preview: hasChanges && lastGoodPreview && previewedPaths === draftPathKey(files) ? lastGoodPreview : null,
		previewStamp,
		isPreviewPending: hasChanges && (isDebouncingPreview || isPreviewing),
	};
}

export type CustomStoryFileEdits = ReturnType<typeof useCustomStoryFileEdits>;

export type CustomStoryDraftPreview = {
	app: StoryApp;
	styles: { path: string; content: string }[];
	usesState: boolean;
	hasLocalState: boolean;
};

export function customStoryUnsavedFiles(
	edits: CustomStoryFileEdits,
	canSave: boolean,
): CustomStoryUnsavedFiles | undefined {
	if (!edits.hasChanges && edits.buildErrors.length === 0) {
		return undefined;
	}
	return {
		count: edits.changedCount,
		onSave: () => void edits.save(),
		onDiscard: edits.discard,
		isSaving: edits.isSaving,
		canSave: canSave && edits.isSavable,
		saveError: edits.saveError?.message ?? null,
	};
}

export function customStoryDraftPreviewKey(edits: CustomStoryFileEdits): string {
	return `draft:${edits.previewStamp}`;
}

function draftPathKey(files: { path: string }[]): string {
	return files
		.map((file) => file.path)
		.sort()
		.join('|');
}

/** Saving goes through the owner's chat, so owner sources resolved by story id alone are read-only here. */
function ownerChatId(source: CustomStoryFileSource): string | null {
	if (source.kind !== 'owner' || typeof source.chatId !== 'string') {
		return null;
	}
	return source.chatId;
}
