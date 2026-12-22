import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { buildStoryTableBlock } from '@nao/shared';
import { appendBlockToStoryCode } from '@nao/shared/story-tabs';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { FilePlus, Pencil, RotateCcw } from 'lucide-react';
import { DataTableCard } from '../data-table-card';
import { Button } from '../ui/button';
import { ToolCallWrapper } from './tool-call-wrapper';
import { LazyTableFormatEditDialog } from './lazy-edit-dialogs';
import type { EditableTableColumn } from '../data-table-card';
import type { ColumnConditionalFormats } from '@nao/shared/conditional-formatting';
import type { displayChart } from '@nao/shared/tools';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import { useAgentMessagesGetter, useAgentRunning, useOptionalAgentActions } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { useSidePanelActions } from '@/contexts/side-panel';
import { LazyStoryViewer } from '@/components/side-panel/lazy-story-viewer';
import { useStoryIds } from '@/hooks/use-story-ids';
import { useSourceQuery } from '@/hooks/use-source-query';
import { useAppendCustomStoryBlock } from '@/hooks/use-append-custom-story-block';
import { trpc } from '@/main';

const EMPTY_COLUMNS: string[] = [];
const EMPTY_ROWS: Record<string, unknown>[] = [];

interface DisplayChartTableProps {
	config?: displayChart.TableInput;
	outputError?: string;
	toolCallId: string;
}

export function DisplayChartTable({ config, outputError, toolCallId }: DisplayChartTableProps) {
	const agent = useOptionalAgentActions();
	const isAgentRunning = useAgentRunning();
	const getMessages = useAgentMessagesGetter();
	const chatId = useChatId();
	const queryClient = useQueryClient();
	const { open: openSidePanel, getState: getSidePanelState } = useSidePanelActions();
	const [isEditOpen, setIsEditOpen] = useState(false);
	const [columnDraft, setColumnDraft] = useState<EditableTableColumn[]>([]);
	const [originalColumnsSnapshot, setOriginalColumnsSnapshot] = useState<{
		toolCallId: string;
		columns: EditableTableColumn[];
	}>();
	const [pendingSaves, setPendingSaves] = useState(0);
	const [saveError, setSaveError] = useState<string>();

	const storyIds = useStoryIds();
	const isEditable = Boolean(agent && !agent.isReadonly && !isAgentRunning);
	const pendingSavesRef = useRef(0);
	const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
	const latestConfigRef = useRef(config);
	const lastPersistedConfigRef = useRef(config);
	const { sourceData, isLoadingRows } = useSourceQuery(config?.query_id);

	const { mutateAsync: updateChart } = useMutation(
		trpc.chart.updateConfig.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: [['chat', 'get']] }),
		}),
	);

	const { mutateAsync: addToStory, isPending: isAddingToStory } = useMutation(
		trpc.story.createVersion.mutationOptions({
			onSuccess: (_data, variables) => {
				queryClient.invalidateQueries({
					queryKey: trpc.story.listVersions.queryKey({
						chatId: variables.chatId,
						storySlug: variables.storySlug,
					}),
				});
				queryClient.invalidateQueries({ queryKey: trpc.story.listAll.queryKey() });
				queryClient.invalidateQueries({
					queryKey: trpc.story.getLatest.queryKey({
						chatId: variables.chatId,
						storySlug: variables.storySlug,
					}),
				});
			},
		}),
	);
	const {
		mutate: addToCustomStory,
		error: addToCustomStoryError,
		isPending: isAddingToCustomStory,
	} = useAppendCustomStoryBlock();
	const columns = sourceData?.columns ?? EMPTY_COLUMNS;
	const rows = (sourceData?.data as Record<string, unknown>[] | undefined) ?? EMPTY_ROWS;
	const configuredColumns = useMemo(
		() => config?.columns ?? columns.map((key) => ({ key, label: undefined })),
		[config?.columns, columns],
	);
	useEffect(() => {
		if (configuredColumns.length === 0) {
			return;
		}
		setOriginalColumnsSnapshot((current) =>
			current?.toolCallId === toolCallId ? current : { toolCallId, columns: normalizeColumns(configuredColumns) },
		);
	}, [configuredColumns, toolCallId]);
	useEffect(() => {
		if (pendingSavesRef.current > 0) {
			return;
		}
		setColumnDraft((current) => (sameColumns(current, configuredColumns) ? current : configuredColumns));
		latestConfigRef.current = config;
		lastPersistedConfigRef.current = config;
	}, [config, configuredColumns]);
	const displayedColumns = columnDraft.length > 0 ? columnDraft : configuredColumns;
	const columnLabels = useMemo(
		() =>
			Object.fromEntries(
				displayedColumns.flatMap(({ key, label }) => (label === undefined ? [] : [[key, label]])),
			),
		[displayedColumns],
	);
	const conditionalFormats = useMemo(
		() => sanitizeConditionalFormats(config?.conditional_formats) ?? {},
		[config?.conditional_formats],
	);

	const persistConfig = useCallback(
		(
			nextFormats: ColumnConditionalFormats,
			nextColumns?: NonNullable<displayChart.TableInput['columns']>,
		): Promise<void> => {
			const baseConfig = latestConfigRef.current ?? config;
			if (!baseConfig) {
				return Promise.resolve();
			}
			const nextConfig: displayChart.TableInput = {
				...baseConfig,
				columns: nextColumns ?? baseConfig.columns,
				conditional_formats: nextFormats,
			};
			latestConfigRef.current = nextConfig;
			agent?.setMessages(applyTableConfigToMessages(getMessages(), toolCallId, nextConfig));
			setSaveError(undefined);
			pendingSavesRef.current += 1;
			setPendingSaves(pendingSavesRef.current);

			const save = saveQueueRef.current
				.catch(() => undefined)
				.then(async () => {
					try {
						await updateChart({ toolCallId, config: nextConfig });
						lastPersistedConfigRef.current = nextConfig;
						setSaveError(undefined);
					} catch (error) {
						if (latestConfigRef.current === nextConfig) {
							const rollbackConfig = lastPersistedConfigRef.current;
							latestConfigRef.current = rollbackConfig;
							if (rollbackConfig) {
								setColumnDraft(resolveConfiguredColumns(rollbackConfig, columns));
								agent?.setMessages(
									applyTableConfigToMessages(getMessages(), toolCallId, rollbackConfig),
								);
							}
						}
						setSaveError(error instanceof Error ? error.message : 'Failed to update table.');
						throw error;
					} finally {
						pendingSavesRef.current -= 1;
						setPendingSaves(pendingSavesRef.current);
					}
				});
			saveQueueRef.current = save;
			return save;
		},
		[agent, columns, config, getMessages, toolCallId, updateChart],
	);

	const commitColumns = useCallback(
		(nextColumns: EditableTableColumn[]) => {
			const normalizedColumns = normalizeColumns(nextColumns);
			setColumnDraft(normalizedColumns);
			const nextFormats =
				sanitizeConditionalFormats(latestConfigRef.current?.conditional_formats) ?? conditionalFormats;
			void persistConfig(nextFormats, normalizedColumns).catch(() => undefined);
		},
		[conditionalFormats, persistConfig],
	);

	const originalColumns =
		originalColumnsSnapshot?.toolCallId === toolCallId ? originalColumnsSnapshot.columns : configuredColumns;
	const hasColumnChanges = !sameColumns(normalizeColumns(displayedColumns), originalColumns);
	const handleRevertColumns = useCallback(() => {
		setColumnDraft(originalColumns);
		commitColumns(originalColumns);
	}, [commitColumns, originalColumns]);

	const handleAddToStory = useCallback(async () => {
		const { isVisible, currentStorySlug, currentStoryTabIndex } = getSidePanelState();
		const latestStoryId = storyIds[storyIds.length - 1];
		const usingVisibleStory = Boolean(isVisible && currentStorySlug && storyIds.includes(currentStorySlug));
		const targetId = usingVisibleStory ? currentStorySlug! : latestStoryId;
		if (!targetId || !chatId || !config) {
			return;
		}

		const data = await queryClient.fetchQuery({
			...trpc.story.listVersions.queryOptions({ chatId, storySlug: targetId }),
			staleTime: 0,
		});
		const latest = data.versions.at(-1);
		if (!latest) {
			return;
		}

		if (data.format === 'custom') {
			addToCustomStory({
				chatId,
				storySlug: targetId,
				versionNumber: latest.version,
				block: {
					component: 'DataTable',
					props: {
						queryId: config.query_id,
						title: config.title || undefined,
						columns: config.columns,
						conditionalFormats: sanitizeConditionalFormats(config.conditional_formats),
					},
				},
			});
			if (!usingVisibleStory) {
				openSidePanel(<LazyStoryViewer chatId={chatId} storySlug={targetId} />, targetId);
			}
			return;
		}

		const tableBlock = buildStoryTableBlock({
			query_id: config.query_id,
			title: config.title,
			columns: config.columns?.map(({ key }) => key),
			column_labels: columnLabels,
			conditional_formats: config.conditional_formats,
		});
		const { code: newCode, tabIndex: openTabIndex } = appendBlockToStoryCode(latest.code, tableBlock, {
			usingVisibleStory,
			activeTabIndex: currentStoryTabIndex,
		});

		await addToStory({
			chatId,
			storySlug: targetId,
			title: data.title,
			code: newCode,
			action: 'update',
		});

		if (!usingVisibleStory) {
			openSidePanel(
				<LazyStoryViewer chatId={chatId} storySlug={targetId} initialTabIndex={openTabIndex} />,
				targetId,
			);
		}
	}, [
		storyIds,
		getSidePanelState,
		chatId,
		config,
		columnLabels,
		queryClient,
		addToStory,
		addToCustomStory,
		openSidePanel,
	]);
	const headerActions = useMemo(
		() =>
			isEditable ? (
				<>
					{storyIds.length > 0 && (
						<Button
							variant='ghost-muted'
							size='icon-xs'
							className='hover:rounded-full hover:bg-accent/70'
							onClick={handleAddToStory}
							disabled={isAddingToStory || isAddingToCustomStory || pendingSaves > 0}
							title='Add to story'
						>
							<FilePlus className='size-3 text-muted-foreground/70' />
						</Button>
					)}
					{pendingSaves > 0 && (
						<span role='status' className='px-1 text-[10px] text-muted-foreground'>
							Saving…
						</span>
					)}
					{hasColumnChanges && (
						<Button
							variant='ghost-muted'
							size='pill'
							onClick={handleRevertColumns}
							title='Restore original column names and order'
						>
							<RotateCcw className='size-3' />
							Revert to original
						</Button>
					)}
					<Button
						variant='ghost-muted'
						size='icon-xs'
						className='hover:rounded-full hover:bg-accent/70'
						onClick={() => setIsEditOpen(true)}
						title='Edit conditional formatting'
						aria-label='Edit conditional formatting'
					>
						<Pencil className='size-3 text-muted-foreground/70' />
					</Button>
				</>
			) : null,
		[
			isEditable,
			storyIds.length,
			handleAddToStory,
			isAddingToStory,
			isAddingToCustomStory,
			pendingSaves,
			hasColumnChanges,
			handleRevertColumns,
		],
	);

	if (outputError) {
		return (
			<ToolCallWrapper defaultExpanded title='Could not display the table'>
				<div className='p-4 text-red-400 text-sm'>{outputError}</div>
			</ToolCallWrapper>
		);
	}

	if (!config || isLoadingRows) {
		return <div className='my-2 text-foreground/50 text-sm'>Loading table...</div>;
	}

	if (!sourceData?.data || sourceData.data.length === 0) {
		return (
			<div className='my-2 text-foreground/50 text-sm'>
				Could not display the table because the data is missing.
			</div>
		);
	}

	return (
		<div className='my-2'>
			<DataTableCard
				data={rows}
				columns={displayedColumns.map(({ key }) => key)}
				columnLabels={columnLabels}
				title={config.title}
				chatId={chatId ?? undefined}
				conditionalFormats={conditionalFormats}
				headerActions={headerActions}
				className='-mx-3'
				columnEditing={
					isEditable
						? {
								columns: displayedColumns,
								onChange: setColumnDraft,
								onCommit: commitColumns,
							}
						: undefined
				}
			/>

			{saveError && (
				<div className='mt-1 text-xs text-red-400' role='alert'>
					Could not save table changes: {saveError}
				</div>
			)}

			{addToCustomStoryError && (
				<div className='mt-1 text-xs text-red-400' role='alert'>
					Could not add the table to the story: {addToCustomStoryError.message}
				</div>
			)}

			{isEditable && isEditOpen && (
				<LazyTableFormatEditDialog
					open={isEditOpen}
					onOpenChange={setIsEditOpen}
					columns={columns}
					columnLabels={columnLabels}
					data={rows}
					formats={conditionalFormats}
					onSave={persistConfig}
					isSaving={pendingSaves > 0}
					description='Apply conditional formatting to table columns. Changes are saved to the chat.'
				/>
			)}
		</div>
	);
}

function resolveConfiguredColumns(config: displayChart.TableInput, sourceColumns: string[]): EditableTableColumn[] {
	return config.columns ?? sourceColumns.map((key) => ({ key }));
}

function normalizeColumns(columns: EditableTableColumn[]): EditableTableColumn[] {
	return columns.map(({ key, label }) => ({
		key,
		...(label?.trim() ? { label: label.trim() } : {}),
	}));
}

function sameColumns(left: EditableTableColumn[], right: EditableTableColumn[]): boolean {
	return (
		left.length === right.length &&
		left.every((column, index) => column.key === right[index]?.key && column.label === right[index]?.label)
	);
}

function applyTableConfigToMessages(
	messages: UIMessage[],
	toolCallId: string,
	config: displayChart.TableInput,
): UIMessage[] {
	return messages.map((message) => {
		let changed = false;
		const parts = message.parts.map((part) => {
			if (part.type !== 'tool-display_chart') {
				return part;
			}
			const toolPart = part as UIToolPart<'display_chart'>;
			if (toolPart.toolCallId !== toolCallId) {
				return part;
			}
			changed = true;
			return { ...toolPart, input: config } as typeof part;
		});
		return changed ? { ...message, parts } : message;
	});
}
