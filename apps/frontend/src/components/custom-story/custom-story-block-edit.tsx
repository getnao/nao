import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useCallback, useMemo, useRef, useState } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type {
	StoryBlockChartConfig,
	StoryBlockEditPayload,
	StoryChartSettingsSave,
	StoryKitBlockChange,
	StoryKitBlockRef,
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
import { askHostToEditStoryKitBlock, HOST_EDIT_DESCRIPTION, storyIdToAskHost } from '@/lib/mcp-app-host';
import { getMcpAppHost, useMcpAppHost } from '@/lib/mcp-app-session';
import { trpc } from '@/main';

const BLOCK_EDIT_DESCRIPTION = 'Changes are saved to the story as a new version.';
const TABLE_FORMAT_EDIT_DESCRIPTION = `Apply conditional formatting to columns. ${BLOCK_EDIT_DESCRIPTION}`;
const TABLE_FORMAT_HOST_EDIT_DESCRIPTION = `Apply conditional formatting to columns. ${HOST_EDIT_DESCRIPTION}`;

export interface StoryEditTargetBase {
	chatId: string;
	storySlug: string;
	versionNumber: number;
}

interface StoryEditDialogTarget extends Omit<StoryEditTargetBase, 'chatId'> {
	storyId: string | null;
	/** Null for a story outside any chat, saved by its id. */
	chatId: string | null;
}

export interface StoryBlockEditTarget extends StoryEditDialogTarget {
	payload: StoryBlockEditPayload;
}

export interface StoryTableFormatEditTarget extends StoryEditDialogTarget {
	request: StoryTableFormatEditRequest;
}

export interface CustomStoryBlockEdits {
	editTarget: StoryBlockEditTarget | null;
	tableFormatTarget: StoryTableFormatEditTarget | null;
	isEditing: boolean;
	editBlock: (payload: StoryBlockEditPayload) => void;
	editTableFormat: (request: StoryTableFormatEditRequest) => void;
	closeBlockEdit: () => void;
	closeTableFormat: () => void;
	closeAll: () => void;
}

/** The chart or table of a custom story being edited, opened from its frame on the given version. */
export function useCustomStoryBlockEdits({
	storyId,
	chatId,
	storySlug,
	versionNumber,
}: Omit<StoryEditDialogTarget, 'versionNumber'> & { versionNumber: number | undefined }): CustomStoryBlockEdits {
	const [editTarget, setEditTarget] = useState<StoryBlockEditTarget | null>(null);
	const [tableFormatTarget, setTableFormatTarget] = useState<StoryTableFormatEditTarget | null>(null);
	const editBlock = useCallback(
		(payload: StoryBlockEditPayload) => {
			if (versionNumber !== undefined) {
				setEditTarget({ storyId, chatId, storySlug, versionNumber, payload });
			}
		},
		[storyId, chatId, storySlug, versionNumber],
	);
	const editTableFormat = useCallback(
		(request: StoryTableFormatEditRequest) => {
			if (versionNumber !== undefined) {
				setTableFormatTarget({ storyId, chatId, storySlug, versionNumber, request });
			}
		},
		[storyId, chatId, storySlug, versionNumber],
	);
	const closeBlockEdit = useCallback(() => setEditTarget(null), []);
	const closeTableFormat = useCallback(() => setTableFormatTarget(null), []);
	const closeAll = useCallback(() => {
		setEditTarget(null);
		setTableFormatTarget(null);
	}, []);
	return {
		editTarget,
		tableFormatTarget,
		isEditing: editTarget !== null || tableFormatTarget !== null,
		editBlock,
		editTableFormat,
		closeBlockEdit,
		closeTableFormat,
		closeAll,
	};
}

/** The chart and table format dialogs of a custom story, open only while its blocks can be edited. */
export function CustomStoryBlockEditDialogs({
	edits,
	canEditBlocks,
	theme,
}: {
	edits: CustomStoryBlockEdits;
	canEditBlocks: boolean;
	theme: StoryTheme;
}) {
	return (
		<>
			<CustomStoryBlockEditDialog
				target={canEditBlocks ? edits.editTarget : null}
				theme={theme}
				onClose={edits.closeBlockEdit}
			/>
			<CustomStoryTableFormatDialog
				target={canEditBlocks ? edits.tableFormatTarget : null}
				onClose={edits.closeTableFormat}
			/>
		</>
	);
}

interface CustomStoryBlockEditDialogProps {
	target: StoryBlockEditTarget | null;
	theme: StoryTheme;
	onClose: () => void;
}

export function CustomStoryBlockEditDialog({ target, theme, onClose }: CustomStoryBlockEditDialogProps) {
	const edit = useChartConfigEdit(target);
	const isInConversation = useMcpAppHost()?.canAsk === true;
	if (!edit) {
		return null;
	}
	return (
		<LazyChartConfigEditDialog
			{...edit}
			open
			onOpenChange={closeOnDismiss(onClose)}
			description={isInConversation ? HOST_EDIT_DESCRIPTION : BLOCK_EDIT_DESCRIPTION}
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
	const isInConversation = useMcpAppHost()?.canAsk === true;
	if (!edit) {
		return null;
	}
	return (
		<LazyTableFormatEditDialog
			{...edit}
			open
			onOpenChange={closeOnDismiss(onClose)}
			description={isInConversation ? TABLE_FORMAT_HOST_EDIT_DESCRIPTION : TABLE_FORMAT_EDIT_DESCRIPTION}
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
	const saveMutation = useSaveBlockEdit();
	const colors = useMemo(() => target && toHexColors(target.payload.colors), [target]);
	const config = useMemo(() => target && colors && toDialogConfig(target.payload.config, colors), [target, colors]);

	if (!target || !colors || !config) {
		return null;
	}

	const { payload } = target;
	const save = async (next: StoryBlockChartConfig) => {
		const change = diffKitBlock(payload.block, payload.config, fromDialogConfig(payload.config, colors, next));
		if (change) {
			await saveMutation.save(target, payload.block, change);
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
	const saveMutation = useSaveBlockEdit();
	if (!target) {
		return null;
	}
	const { request } = target;
	const save = async (next: ColumnConditionalFormats) => {
		const change = tableFormatChange(request.formats, next);
		if (change) {
			await saveMutation.save(target, request.block, change);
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
 * Until the story refetches, the frame still sends the version and block props it loaded with: saves run
 * one after the other on the version the previous one published, and on the block as it left it.
 */
export function useSaveChartSettings(target: StoryEditTargetBase | null, storyId: string | null) {
	const { mutateAsync } = useSaveBlockEditMutation({ waitForRefresh: false });
	const unseenSaves = useRef<UnseenSettingsSaves | null>(null);
	const pendingSave = useRef<Promise<unknown>>(Promise.resolve());

	const save = useCallback(
		async ({ block, settings }: StoryChartSettingsSave) => {
			if (getMcpAppHost()?.canAsk) {
				askHostToEditStoryKitBlock(storyIdToAskHost(storyId), block, settingsChange(settings));
				return;
			}
			if (!target) {
				throw new Error('This story has no version to change yet.');
			}
			const storyKey = `${target.chatId}/${target.storySlug}`;
			const unseen = unseenSaves.current;
			const ahead = unseen?.storyKey === storyKey && unseen.version > target.versionNumber ? unseen : null;
			const loadedBlockKey = JSON.stringify(block);
			const currentBlock = ahead?.blocks.get(loadedBlockKey) ?? block;
			const { version } = await mutateAsync({
				...target,
				versionNumber: ahead?.version ?? target.versionNumber,
				block: currentBlock,
				change: settingsChange(settings),
			});
			const blocks = new Map(ahead?.blocks);
			blocks.set(loadedBlockKey, withSettings(currentBlock, settings));
			unseenSaves.current = { storyKey, version, blocks };
		},
		[mutateAsync, target, storyId],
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

interface UnseenSettingsSaves {
	storyKey: string;
	version: number;
	blocks: Map<string, ChartBlock>;
}

type ChartBlock = StoryChartSettingsSave['block'];

function settingsChange(settings: unknown) {
	return isCleared(settings) ? { set: {}, unset: ['settings'] } : { set: { settings }, unset: [] };
}

function withSettings(block: ChartBlock, settings: unknown): ChartBlock {
	const { settings: _previous, ...props } = block.props;
	return { ...block, props: isCleared(settings) ? props : { ...props, settings } };
}

function isCleared(settings: unknown): boolean {
	return settings === null || settings === undefined;
}

/** Saves a block edit as a new version, or in a conversation asks it to, since the view there cannot save. */
function useSaveBlockEdit() {
	const mutation = useSaveBlockEditMutation();
	const standaloneMutation = useSaveStandaloneBlockEditMutation();
	const save = async (target: StoryEditDialogTarget, block: StoryKitBlockRef, change: StoryKitBlockChange) => {
		if (getMcpAppHost()?.canAsk) {
			askHostToEditStoryKitBlock(storyIdToAskHost(target.storyId), block, change);
			return;
		}
		const { chatId, storyId, storySlug, versionNumber } = target;
		if (chatId) {
			await mutation.mutateAsync({ chatId, storySlug, versionNumber, block, change });
		} else if (storyId) {
			await standaloneMutation.mutateAsync({ storyId, versionNumber, block, change });
		}
	};
	return { save, isPending: mutation.isPending || standaloneMutation.isPending };
}

function useSaveStandaloneBlockEditMutation() {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.standaloneCustomStory.editBlock.mutationOptions({
			onSuccess: async (_result, { storyId }) => {
				await Promise.all([
					queryClient.invalidateQueries({
						queryKey: trpc.standaloneCustomStory.listVersions.queryKey({ storyId }),
					}),
					queryClient.invalidateQueries({
						queryKey: trpc.standaloneCustomStory.getVersion.queryKey({ storyId }),
					}),
					queryClient.invalidateQueries({ queryKey: trpc.story.listStandalone.queryKey() }),
				]);
			},
		}),
	);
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
