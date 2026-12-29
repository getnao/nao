import { formatCount } from '@nao/shared';
import { sanitizeConditionalFormats } from '@nao/shared/conditional-formatting';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { skipToken, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { FilePlus, Pencil, RotateCcw } from 'lucide-react';
import { AddChartToStoryMenu } from '../add-to-story-menu';
import { DataTableCard } from '../data-table-card';
import { Button } from '../ui/button';
import { ToolCallWrapper } from './tool-call-wrapper';
import { LazyTableFormatEditDialog } from './lazy-edit-dialogs';
import type { EditableTableColumn } from '../data-table-card';
import type { displayChart } from '@nao/shared/tools';
import type { UIMessage, UIToolPart } from '@nao/backend/chat';
import { useAgentMessagesGetter, useAgentRunning, useOptionalAgentActions } from '@/contexts/agent.provider';
import { useChatId } from '@/hooks/use-chat-id';
import { useEditableChatStories } from '@/hooks/use-mentioned-stories';
import { useSourceQuery } from '@/hooks/use-source-query';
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
	const [isEditOpen, setIsEditOpen] = useState(false);
	const [columnDraft, setColumnDraft] = useState<EditableTableColumn[]>([]);
	const [pendingSaves, setPendingSaves] = useState(0);
	const [saveError, setSaveError] = useState<string>();

	const isEditable = Boolean(agent && !agent.isReadonly && !isAgentRunning);
	const targetStories = useEditableChatStories(isEditable);
	const pendingSavesRef = useRef(0);
	const saveQueueRef = useRef<Promise<void>>(Promise.resolve());
	const latestConfigRef = useRef(config);
	const lastPersistedConfigRef = useRef(config);
	const { sourceQuery, sourceData, isLoadingRows } = useSourceQuery(config?.query_id);
	const sourceToolCallId = sourceQuery?.toolCallId;
	const sourceRevision = sourceQuery?.output.revision;
	const showMatchingTotals = config?.show_totals && config.totals_scope === 'matching';
	const totalsSource = sourceToolCallId ? { toolCallId, sourceToolCallId, revision: sourceRevision } : undefined;
	const totalsOptionsInput = !outputError && (config?.show_totals || isEditOpen) ? totalsSource : undefined;
	const {
		data: totalsOptions,
		isError: totalsOptionsError,
		isPending: isCheckingTotals,
	} = useQuery({
		...trpc.chart.getTableTotalsOptions.queryOptions(totalsOptionsInput ?? skipToken),
		enabled: !isAgentRunning,
		staleTime: Infinity,
		gcTime: 0,
	});
	const calculation = useMutation(trpc.chart.calculateTableTotals.mutationOptions({ retry: false }));
	const calculationIsCurrent =
		totalsSource &&
		calculation.variables?.toolCallId === totalsSource.toolCallId &&
		calculation.variables.sourceToolCallId === totalsSource.sourceToolCallId &&
		calculation.variables.revision === totalsSource.revision;
	const matchingTotals = showMatchingTotals && calculationIsCurrent ? calculation.data : undefined;
	const matchingValues = useMemo(() => (matchingTotals ? new Map(matchingTotals.sums) : undefined), [matchingTotals]);
	const calculationError = calculationIsCurrent ? calculation.error?.message : undefined;
	const calculateMatchingTotals =
		isEditable && totalsSource && totalsOptions?.can_total_all_matching_rows
			? () => calculation.mutateAsync(totalsSource)
			: undefined;

	const { mutateAsync: updateChart } = useMutation(
		trpc.chart.updateConfig.mutationOptions({
			onSuccess: () => queryClient.invalidateQueries({ queryKey: [['chat', 'get']] }),
		}),
	);

	const columns = sourceData?.columns ?? EMPTY_COLUMNS;
	const summableColumns = totalsOptions?.summable_columns;
	const exactColumnSums = sourceData?.exact_column_sums;
	const approximateColumnSums = sourceData?.approximate_column_sums;
	const hasSumMetadata = Boolean(exactColumnSums || approximateColumnSums);
	const nonFiniteValueCounts = sourceData?.non_finite_value_counts;
	const rows = (sourceData?.data as Record<string, unknown>[] | undefined) ?? EMPTY_ROWS;
	const hasFullResult = !isLoadingRows && !sourceData?.is_preview && sourceData?.row_count === rows.length;
	const configuredColumns = useMemo(
		() => config?.columns ?? columns.map((key) => ({ key, label: undefined })),
		[config?.columns, columns],
	);
	const originalColumns = useMemo(
		() => normalizeColumns(config?.original_columns ?? configuredColumns),
		[config?.original_columns, configuredColumns],
	);
	useEffect(() => {
		if (pendingSavesRef.current > 0) {
			return;
		}
		setColumnDraft((current) => (sameColumns(current, configuredColumns) ? current : configuredColumns));
		latestConfigRef.current = config;
		lastPersistedConfigRef.current = config;
	}, [config, configuredColumns]);
	const displayedColumns = columnDraft.length > 0 ? columnDraft : configuredColumns;
	const showReturnedTotals = config?.show_totals && !showMatchingTotals;
	const totals = useMemo(() => {
		if (!hasFullResult || !showReturnedTotals || !summableColumns || !hasSumMetadata) {
			return undefined;
		}
		const values = new Map(exactColumnSums?.filter(([key]) => summableColumns.includes(key)));
		const approximateColumns = new Set<string>();
		for (const [key, total] of approximateColumnSums ?? []) {
			if (summableColumns.includes(key) && !values.has(key)) {
				values.set(key, total);
				approximateColumns.add(key);
			}
		}
		return {
			values,
			approximateColumns,
			skippedValueCounts: new Map(nonFiniteValueCounts?.filter(([key]) => values.has(key))),
		};
	}, [
		approximateColumnSums,
		exactColumnSums,
		hasFullResult,
		hasSumMetadata,
		nonFiniteValueCounts,
		showReturnedTotals,
		summableColumns,
	]);
	const returnedRowTotals = displayedColumns.some(({ key }) => totals?.values.has(key)) ? totals : undefined;
	const rowTotals =
		matchingTotals && matchingValues
			? {
					values: matchingValues,
					scope: 'matching' as const,
					approximateColumns: matchingTotals.approximate_columns
						? new Set(matchingTotals.approximate_columns)
						: undefined,
				}
			: returnedRowTotals;
	const hasUnavailableTotals = displayedColumns.some(({ key }) =>
		showMatchingTotals
			? matchingValues?.get(key) === null
			: showReturnedTotals && hasFullResult && summableColumns?.includes(key) && !totals?.values.has(key),
	);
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
			changes: Pick<displayChart.TableInput, 'columns' | 'conditional_formats' | 'show_totals' | 'totals_scope'>,
		): Promise<void> => {
			const baseConfig = latestConfigRef.current ?? config;
			if (!baseConfig) {
				return Promise.resolve();
			}
			const nextConfig: displayChart.TableInput = {
				...baseConfig,
				...changes,
			};
			if (changes.columns && !nextConfig.original_columns) {
				nextConfig.original_columns = originalColumns;
			}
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
		[agent, columns, config, getMessages, originalColumns, toolCallId, updateChart],
	);

	const commitColumns = useCallback(
		(nextColumns: EditableTableColumn[]) => {
			const normalizedColumns = normalizeColumns(nextColumns);
			setColumnDraft(normalizedColumns);
			const nextFormats =
				sanitizeConditionalFormats(latestConfigRef.current?.conditional_formats) ?? conditionalFormats;
			void persistConfig({ columns: normalizedColumns, conditional_formats: nextFormats }).catch(() => undefined);
		},
		[conditionalFormats, persistConfig],
	);

	const hasColumnChanges = !sameColumns(normalizeColumns(displayedColumns), originalColumns);
	const handleRevertColumns = useCallback(() => {
		setColumnDraft(originalColumns);
		commitColumns(originalColumns);
	}, [commitColumns, originalColumns]);

	const headerActions = useMemo(
		() =>
			isEditable ? (
				<>
					{targetStories.length > 0 && (
						<AddChartToStoryMenu label='Add table to' toolCallId={toolCallId} stories={targetStories}>
							<Button
								variant='ghost-muted'
								size='icon-xs'
								className='hover:rounded-full hover:bg-accent/70'
								disabled={pendingSaves > 0}
								title='Add to story'
							>
								<FilePlus className='size-3 text-muted-foreground/70' />
							</Button>
						</AddChartToStoryMenu>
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
						title='Edit table'
						aria-label='Edit table'
					>
						<Pencil className='size-3 text-muted-foreground/70' />
					</Button>
				</>
			) : null,
		[isEditable, targetStories, toolCallId, pendingSaves, hasColumnChanges, handleRevertColumns],
	);

	if (outputError) {
		return (
			<ToolCallWrapper defaultExpanded title='Could not display the table'>
				<div className='p-4 text-red-400 text-sm'>{outputError}</div>
			</ToolCallWrapper>
		);
	}

	if (!config || isLoadingRows) {
		return (
			<div className='my-2 text-foreground/50 text-sm' data-replay-target-id={toolCallId}>
				Loading table...
			</div>
		);
	}

	if (!sourceData?.data || sourceData.data.length === 0) {
		return (
			<div className='my-2 text-foreground/50 text-sm' data-replay-target-id={toolCallId}>
				Could not display the table because the data is missing.
			</div>
		);
	}

	return (
		<div className='my-2' data-replay-target-id={toolCallId}>
			<DataTableCard
				data={rows}
				nonFiniteRowIndexes={hasFullResult ? sourceData.non_finite_row_indexes : undefined}
				rowTotals={rowTotals}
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

			{showMatchingTotals && !rowTotals && !isEditOpen && (
				<div className='mt-1 flex flex-wrap items-center gap-2 text-xs text-muted-foreground'>
					{calculationError ? (
						<span role='alert'>{calculationError}</span>
					) : (
						<span role='status'>
							{calculation.isPending
								? 'Calculating totals in the warehouse…'
								: totalsOptionsInput && isCheckingTotals
									? 'Checking whether all results can be totaled…'
									: totalsOptions?.can_total_all_matching_rows
										? 'Totals for all results haven’t been calculated.'
										: 'Totals for all results are unavailable.'}
						</span>
					)}
					{calculateMatchingTotals && (
						<Button
							type='button'
							variant='outline'
							size='sm'
							onClick={() => void calculateMatchingTotals().catch(() => undefined)}
							disabled={pendingSaves > 0 || calculation.isPending}
						>
							Recalculate totals
						</Button>
					)}
				</div>
			)}

			{hasUnavailableTotals && (
				<p className='mt-1 text-xs text-muted-foreground'>
					{showReturnedTotals && !hasSumMetadata
						? 'This saved result doesn’t include totals. Rerun the query to calculate them.'
						: 'Totals aren’t available for every summable column.'}
				</p>
			)}

			{showReturnedTotals && !rowTotals && !hasUnavailableTotals && (
				<p className='mt-1 text-xs text-muted-foreground'>
					{!hasFullResult
						? 'Totals are unavailable until all returned rows are loaded.'
						: summableColumns
							? 'No summable values were identified for this table.'
							: totalsOptionsError || !sourceToolCallId
								? 'Could not identify summable columns for this table.'
								: 'Checking which columns can be totaled…'}
				</p>
			)}

			{saveError && (
				<div className='mt-1 text-xs text-red-400' role='alert'>
					Could not save table changes: {saveError}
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
					showTotals={config.show_totals ?? false}
					totalsScope={config.totals_scope}
					returnedRowsLabel={hasFullResult ? formatCount(rows.length, 'row') : undefined}
					isCheckingTotals={Boolean(totalsOptionsInput) && isCheckingTotals}
					totalsOptionsError={totalsOptionsError}
					onCalculateTotals={calculateMatchingTotals}
					isCalculatingTotals={calculation.isPending}
					calculationError={calculationError}
					onSave={async (formats, showTotals, totalsScope) => {
						await persistConfig({
							conditional_formats: formats,
							...(showTotals !== undefined && { show_totals: showTotals }),
							...(totalsScope !== undefined && { totals_scope: totalsScope }),
						});
						if (showTotals === false || totalsScope === 'returned') {
							calculation.reset();
						}
					}}
					isSaving={pendingSaves > 0}
					description='Customize how this table displays its results.'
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
