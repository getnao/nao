import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type {
	StoryBlockChartConfig,
	StoryBlockEditPayload,
	StoryChartSettingsSave,
	StoryTableFormatEditRequest,
} from '@nao/shared/story-app';
import type { StoryTheme } from '@nao/shared/story-theme';

import { LazyChartConfigEditDialog, LazyTableFormatEditDialog } from '@/components/tool-calls/lazy-edit-dialogs';
import {
	diffKitBlock,
	fromDialogConfig,
	tableFormatChange,
	toDialogConfig,
	toHexColors,
} from '@/lib/story-kit-block-edit';
import { trpc } from '@/main';

const BLOCK_EDIT_DESCRIPTION = 'Changes are saved to the story as a new version.';
const TABLE_FORMAT_EDIT_DESCRIPTION = `Apply conditional formatting to columns. ${BLOCK_EDIT_DESCRIPTION}`;

export interface StoryEditTargetBase {
	chatId: string;
	storySlug: string;
	versionNumber: number;
}

export interface StoryBlockEditTarget extends StoryEditTargetBase {
	payload: StoryBlockEditPayload;
}

export interface StoryTableFormatEditTarget extends StoryEditTargetBase {
	request: StoryTableFormatEditRequest;
}

interface CustomStoryBlockEditDialogProps {
	target: StoryBlockEditTarget | null;
	theme: StoryTheme;
	onClose: () => void;
}

export function CustomStoryBlockEditDialog({ target, theme, onClose }: CustomStoryBlockEditDialogProps) {
	const edit = useChartConfigEdit(target);
	if (!edit) {
		return null;
	}
	return (
		<LazyChartConfigEditDialog
			{...edit}
			open
			onOpenChange={closeOnDismiss(onClose)}
			description={BLOCK_EDIT_DESCRIPTION}
			previewTheme={theme}
		/>
	);
}

interface CustomStoryTableFormatDialogProps {
	target: StoryTableFormatEditTarget | null;
	onClose: () => void;
}

export function CustomStoryTableFormatDialog({ target, onClose }: CustomStoryTableFormatDialogProps) {
	const edit = useTableFormatEdit(target);
	if (!edit) {
		return null;
	}
	return (
		<LazyTableFormatEditDialog
			{...edit}
			open
			onOpenChange={closeOnDismiss(onClose)}
			description={TABLE_FORMAT_EDIT_DESCRIPTION}
		/>
	);
}

function closeOnDismiss(onClose: () => void) {
	return (open: boolean) => {
		if (!open) {
			onClose();
		}
	};
}

function useChartConfigEdit(target: StoryBlockEditTarget | null) {
	const saveMutation = useSaveBlockEditMutation();
	const colors = useMemo(() => target && toHexColors(target.payload.colors), [target]);
	const config = useMemo(() => target && colors && toDialogConfig(target.payload.config, colors), [target, colors]);

	if (!target || !colors || !config) {
		return null;
	}

	const { chatId, storySlug, versionNumber, payload } = target;
	const save = async (next: StoryBlockChartConfig) => {
		const change = diffKitBlock(payload.block, payload.config, fromDialogConfig(payload.config, colors, next));
		if (change) {
			await saveMutation.mutateAsync({ chatId, storySlug, versionNumber, block: payload.block, change });
		}
	};

	return {
		config,
		availableColumns: payload.columns,
		data: payload.rows,
		palette: colors.palette,
		enforceExportSafeFormats: false,
		isSaving: saveMutation.isPending,
		onSave: save,
	};
}

function useTableFormatEdit(target: StoryTableFormatEditTarget | null) {
	const saveMutation = useSaveBlockEditMutation();
	if (!target) {
		return null;
	}
	const { chatId, storySlug, versionNumber, request } = target;
	const save = async (next: ColumnConditionalFormats) => {
		const change = tableFormatChange(request.formats, next);
		if (change) {
			await saveMutation.mutateAsync({ chatId, storySlug, versionNumber, block: request.block, change });
		}
	};
	return {
		columns: request.columns,
		data: request.rows,
		formats: request.formats,
		onSave: save,
		isSaving: saveMutation.isPending,
	};
}

/**
 * Writes a chart plugin's settings into the `settings` prop of its block, as a new version of the story.
 * Saves run one after the other on the version the previous one published, since the target only
 * catches up once the story refetches.
 */
export function useSaveChartSettings(target: StoryEditTargetBase | null) {
	const { mutateAsync } = useSaveBlockEditMutation({ waitForRefresh: false });
	const publishedVersion = useRef<{ storyKey: string; version: number } | null>(null);
	const pendingSave = useRef<Promise<unknown>>(Promise.resolve());

	const save = useCallback(
		async ({ block, settings }: StoryChartSettingsSave) => {
			if (!target) {
				throw new Error('This story has no version to change yet.');
			}
			const storyKey = `${target.chatId}/${target.storySlug}`;
			const published = publishedVersion.current?.storyKey === storyKey ? publishedVersion.current.version : 0;
			const { version } = await mutateAsync({
				...target,
				versionNumber: Math.max(target.versionNumber, published),
				block,
				change: settingsChange(settings),
			});
			publishedVersion.current = { storyKey, version };
		},
		[mutateAsync, target],
	);

	return useCallback(
		(request: StoryChartSettingsSave) => {
			const next = pendingSave.current.then(() => save(request));
			pendingSave.current = next.catch(() => undefined);
			return next;
		},
		[save],
	);
}

function settingsChange(settings: unknown) {
	return settings === null || settings === undefined
		? { set: {}, unset: ['settings'] }
		: { set: { settings }, unset: [] };
}

/**
 * The refresh shows the new version, which replaces the story frame: a frame waiting for the save
 * confirmation must get it before, so it saves with `waitForRefresh: false`.
 */
function useSaveBlockEditMutation({ waitForRefresh = true }: { waitForRefresh?: boolean } = {}) {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.story.editCustomStoryBlock.mutationOptions({
			onSuccess: async (_result, { chatId, storySlug }) => {
				const refresh = refreshStoryQueries(queryClient, chatId, storySlug);
				if (waitForRefresh) {
					await refresh;
				}
			},
		}),
	);
}

function refreshStoryQueries(queryClient: QueryClient, chatId: string, storySlug: string) {
	return Promise.all([
		queryClient.invalidateQueries({
			queryKey: trpc.story.listVersions.queryKey({ chatId, storySlug }),
		}),
		queryClient.invalidateQueries({
			queryKey: trpc.story.getCustomVersion.queryKey({ chatId, storySlug }),
		}),
		queryClient.invalidateQueries({ queryKey: trpc.story.listAll.queryKey() }),
	]);
}
