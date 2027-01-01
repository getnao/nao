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
import type { ChartEditorView } from '@/components/tool-calls/display-chart-edit-dialog';
import type { SourceQuery } from '@/lib/execute-sql-messages';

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
	const { save, isPending } = useSaveBlockEdit();
	if (!target) {
		return null;
	}
	const { payload } = target;
	return (
		<KitChartEditDialog
			payload={payload}
			onSaveChange={(change) => save(target, payload.block, change)}
			isSaving={isPending}
			description={BLOCK_EDIT_DESCRIPTION}
			theme={theme}
			onClose={onClose}
		/>
	);
}

interface CustomStoryTableFormatDialogProps {
	target: StoryTableFormatEditTarget | null;
	onClose: () => void;
}

export function CustomStoryTableFormatDialog({ target, onClose }: CustomStoryTableFormatDialogProps) {
	const { save, isPending } = useSaveBlockEdit();
	if (!target) {
		return null;
	}
	const { request } = target;
	return (
		<KitTableFormatDialog
			request={request}
			onSaveChange={(change) => save(target, request.block, change)}
			isSaving={isPending}
			description={BLOCK_EDIT_DESCRIPTION}
			onClose={onClose}
		/>
	);
}

interface KitEditDialogProps {
	onSaveChange: (change: StoryKitBlockChange) => Promise<unknown>;
	isSaving: boolean;
	description: string;
	onClose: () => void;
}

interface KitChartEditDialogProps extends KitEditDialogProps {
	payload: StoryBlockEditPayload;
	theme?: StoryTheme;
	/** Lets the dialog show and edit the SQL of the chart. */
	sourceQuery?: SourceQuery | null;
	initialView?: ChartEditorView;
}

/** The chart editor on a story-kit block, which saves the props that changed. */
export function KitChartEditDialog({
	payload,
	theme,
	sourceQuery,
	initialView,
	onSaveChange,
	isSaving,
	description,
	onClose,
}: KitChartEditDialogProps) {
	const colors = useMemo(() => toHexColors(payload.colors), [payload]);
	const config = useMemo(() => toDialogConfig(payload.config, colors), [payload, colors]);
	const save = async (next: StoryBlockChartConfig) => {
		const change = diffKitBlock(payload.block, payload.config, fromDialogConfig(payload.config, colors, next));
		if (change) {
			await onSaveChange(change);
		}
	};
	return (
		<LazyChartConfigEditDialog
			open
			onOpenChange={closeOnDismiss(onClose)}
			config={config}
			availableColumns={payload.columns}
			data={payload.rows}
			palette={colors.palette}
			enforceExportSafeFormats={false}
			isSaving={isSaving}
			onSave={save}
			description={description}
			previewTheme={theme}
			sourceQuery={sourceQuery}
			initialView={initialView}
			isKitBlock
		/>
	);
}

interface KitTableFormatDialogProps extends KitEditDialogProps {
	request: StoryTableFormatEditRequest;
}

export function KitTableFormatDialog({
	request,
	onSaveChange,
	isSaving,
	description,
	onClose,
}: KitTableFormatDialogProps) {
	const save = async (next: ColumnConditionalFormats) => {
		const change = tableFormatChange(request.formats, next);
		if (change) {
			await onSaveChange(change);
		}
	};
	return (
		<LazyTableFormatEditDialog
			open
			onOpenChange={closeOnDismiss(onClose)}
			columns={request.columns}
			data={request.rows}
			formats={request.formats}
			onSave={save}
			isSaving={isSaving}
			description={`Apply conditional formatting to columns. ${description}`}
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

/**
 * Writes a chart plugin's settings into the `settings` prop of its block, as a new version of the story.
 * Until the story refetches, the frame still sends the version and block props it loaded with: saves run
 * one after the other on the version the previous one published, and on the block as it left it.
 */
export function useSaveChartSettings(target: ChartSettingsTarget | null) {
	const { mutateAsync: saveChatStoryBlock } = useSaveBlockEditMutation({ waitForRefresh: false });
	const { mutateAsync: saveStandaloneBlock } = useSaveStandaloneBlockEditMutation({ waitForRefresh: false });
	const unseenSaves = useRef<UnseenSettingsSaves | null>(null);
	const pendingSave = useRef<Promise<unknown>>(Promise.resolve());

	const save = useCallback(
		async ({ block, settings }: StoryChartSettingsSave) => {
			if (!target) {
				throw new Error('This story has no version to change yet.');
			}
			const storyKey = 'chatId' in target ? `${target.chatId}/${target.storySlug}` : target.storyId;
			const unseen = unseenSaves.current;
			const ahead = unseen?.storyKey === storyKey && unseen.version > target.versionNumber ? unseen : null;
			const loadedBlockKey = JSON.stringify(block);
			const currentBlock = ahead?.blocks.get(loadedBlockKey) ?? block;
			const edit = {
				versionNumber: ahead?.version ?? target.versionNumber,
				block: currentBlock,
				change: settingsChange(settings),
			};
			const { version } =
				'chatId' in target
					? await saveChatStoryBlock({ chatId: target.chatId, storySlug: target.storySlug, ...edit })
					: await saveStandaloneBlock({ storyId: target.storyId, ...edit });
			const blocks = new Map(ahead?.blocks);
			blocks.set(loadedBlockKey, withSettings(currentBlock, settings));
			unseenSaves.current = { storyKey, version, blocks };
		},
		[saveChatStoryBlock, saveStandaloneBlock, target],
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

/** A chat story by its chat and slug, or a story outside any chat by its id. */
type ChartSettingsTarget = StoryEditTargetBase | { storyId: string; versionNumber: number };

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

/** Saves a block edit as a new version, on the chat story or on the story outside any chat. */
function useSaveBlockEdit() {
	const mutation = useSaveBlockEditMutation();
	const standaloneMutation = useSaveStandaloneBlockEditMutation();
	const save = async (target: StoryEditDialogTarget, block: StoryKitBlockRef, change: StoryKitBlockChange) => {
		const { chatId, storyId, storySlug, versionNumber } = target;
		if (chatId) {
			await mutation.mutateAsync({ chatId, storySlug, versionNumber, block, change });
		} else if (storyId) {
			await standaloneMutation.mutateAsync({ storyId, versionNumber, block, change });
		}
	};
	return { save, isPending: mutation.isPending || standaloneMutation.isPending };
}

function useSaveStandaloneBlockEditMutation({ waitForRefresh = true }: { waitForRefresh?: boolean } = {}) {
	const queryClient = useQueryClient();
	return useMutation(
		trpc.standaloneCustomStory.editBlock.mutationOptions({
			onSuccess: async (_result, { storyId }) => {
				const refresh = Promise.all([
					queryClient.invalidateQueries({
						queryKey: trpc.standaloneCustomStory.listVersions.queryKey({ storyId }),
					}),
					queryClient.invalidateQueries({
						queryKey: trpc.standaloneCustomStory.getVersion.queryKey({ storyId }),
					}),
					queryClient.invalidateQueries({ queryKey: trpc.story.listStandalone.queryKey() }),
				]);
				if (waitForRefresh) {
					await refresh;
				}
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
