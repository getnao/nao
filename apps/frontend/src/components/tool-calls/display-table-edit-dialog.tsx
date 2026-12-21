import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import {
	arrayMove,
	horizontalListSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import {
	colorToHex,
	createCellBackgroundResolver,
	DEFAULT_THRESHOLD_COLOR,
	getColorScaleEndpoints,
} from '@nao/shared/conditional-formatting';
import { formatCellValue, formatColumnLabel, getFormattableColumnType } from '@nao/shared/story-table-utils';
import { GripVertical, Pencil, Pipette } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { TabBar, TabPanel } from '../ui/tab-bar';
import type { DragEndEvent } from '@dnd-kit/core';
import type {
	ColumnConditionalFormats,
	ColorScaleRule,
	ConditionalFormatRule,
	StringOperator,
	StringRule,
	ThresholdOperator,
} from '@nao/shared/conditional-formatting';
import type { FormattableColumnType } from '@nao/shared/story-table-utils';
import type { displayChart } from '@nao/shared/tools';

type RuleKind = 'none' | 'color-scale' | 'threshold' | 'boolean' | 'string';

const RULE_KIND_LABELS: Record<Exclude<RuleKind, 'none'>, string> = {
	'color-scale': 'Color scale',
	threshold: 'Threshold',
	boolean: 'Boolean',
	string: 'String',
};

const RULE_KINDS_BY_TYPE: Record<FormattableColumnType, Exclude<RuleKind, 'none'>[]> = {
	numeric: ['color-scale', 'threshold'],
	boolean: ['boolean'],
	string: ['string'],
};

const OPERATOR_OPTIONS: { value: ThresholdOperator; label: string }[] = [
	{ value: '>=', label: '≥' },
	{ value: '>', label: '>' },
	{ value: '<=', label: '≤' },
	{ value: '<', label: '<' },
	{ value: '=', label: '=' },
];

const STRING_OPERATOR_OPTIONS: { value: StringOperator; label: string }[] = [
	{ value: 'equals', label: 'equals' },
	{ value: 'in', label: 'in list' },
	{ value: 'like', label: 'contains' },
];

const DEFAULT_THRESHOLD_HEX = '#22c55e';
const DEFAULT_SCALE_HEX = '#3b82f6';
const DEFAULT_TRUE_COLOR = 'rgba(34, 197, 94, 0.32)';
const DEFAULT_FALSE_COLOR = 'rgba(239, 68, 68, 0.32)';
const DEFAULT_TRUE_HEX = '#22c55e';
const DEFAULT_FALSE_HEX = '#ef4444';

interface TableFormatEditDialogProps extends Omit<TableFormatEditFormProps, 'onCancel' | 'onSaved'> {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	description?: string;
}

/** Presentational dialog for editing table columns and their conditional formatting. */
export function TableFormatEditDialog({
	open,
	onOpenChange,
	description = 'Apply conditional formatting to table columns.',
	...form
}: TableFormatEditDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent
				className={`min-w-0 overflow-x-hidden max-h-[90vh] overflow-y-auto ${
					form.editColumns === false ? 'sm:max-w-xl' : 'sm:max-w-4xl'
				}`}
			>
				<DialogHeader>
					<DialogTitle>{form.editColumns === false ? 'Conditional formatting' : 'Edit table'}</DialogTitle>
					<DialogDescription className='text-sm text-muted-foreground font-medium'>
						{description}
					</DialogDescription>
				</DialogHeader>
				{open && (
					<TableFormatEditForm
						{...form}
						onCancel={() => onOpenChange(false)}
						onSaved={() => onOpenChange(false)}
					/>
				)}
			</DialogContent>
		</Dialog>
	);
}

type EditableColumn = NonNullable<displayChart.TableInput['columns']>[number];

interface FormattableColumn {
	column: string;
	label: string;
	type: FormattableColumnType;
}

interface TableFormatEditFormProps {
	columns: string[];
	editableColumns?: EditableColumn[];
	data: Record<string, unknown>[];
	formats: ColumnConditionalFormats;
	onSave: (formats: ColumnConditionalFormats, columns?: EditableColumn[]) => Promise<void>;
	isSaving?: boolean;
	editColumns?: boolean;
	onCancel: () => void;
	onSaved: () => void;
}

function TableFormatEditForm({
	columns,
	editableColumns,
	data,
	formats,
	onSave,
	isSaving = false,
	editColumns = true,
	onCancel,
	onSaved,
}: TableFormatEditFormProps) {
	const [formatDraft, setFormatDraft] = useState(formats);
	const [columnDraft, setColumnDraft] = useState(editableColumns);
	const [selectedColumnKey, setSelectedColumnKey] = useState<string>();
	const [error, setError] = useState<string | null>(null);

	const formattableColumns = useMemo(() => {
		const editable = columnDraft ?? columns.map((key) => ({ key, label: undefined }));

		return editable
			.map(({ key, label }) => ({
				column: key,
				label: label?.trim() || formatColumnLabel(key),
				type: getFormattableColumnType(data, key),
			}))
			.filter((entry): entry is FormattableColumn => entry.type !== null);
	}, [columnDraft, columns, data]);
	const selectedColumn = columnDraft?.find(({ key }) => key === selectedColumnKey);
	const selectedFormattableColumn = formattableColumns.find(({ column }) => column === selectedColumnKey);
	const activeFormattingColumnKey = selectedColumnKey ?? (editColumns ? undefined : formattableColumns[0]?.column);

	const setColumnRule = (column: string, rule: ConditionalFormatRule | undefined) => {
		setFormatDraft((prev) => {
			const next = { ...prev };
			if (rule) {
				next[column] = rule;
			} else {
				delete next[column];
			}
			return next;
		});
	};

	const setColumnLabel = (key: string, label: string) => {
		setColumnDraft((current) => current?.map((column) => (column.key === key ? { ...column, label } : column)));
	};

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		try {
			await onSave(
				formatDraft,
				editColumns
					? columnDraft?.map(({ key, label }) => ({
							key,
							...(label?.trim() ? { label: label.trim() } : {}),
						}))
					: undefined,
			);
			onSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to update table.');
		}
	};

	return (
		<form onSubmit={handleSubmit} className='flex min-w-0 max-w-full flex-col gap-3'>
			{editColumns ? (
				<>
					{columnDraft && (
						<section className='flex min-w-0 max-w-full flex-col gap-2'>
							<div>
								<h3 className='text-sm font-medium text-foreground'>Preview</h3>
								<p className='text-xs text-muted-foreground'>
									Drag headings to reorder. Edit a heading to rename it.
								</p>
							</div>
							<TablePreviewEditor
								columns={columnDraft}
								data={data}
								formats={formatDraft}
								onChange={setColumnDraft}
								selectedColumnKey={selectedColumnKey}
								onSelectColumn={setSelectedColumnKey}
								disabled={isSaving}
								canReorder={true}
							/>
						</section>
					)}
					{selectedColumn && (
						<section className='flex flex-col gap-3 rounded-xl bg-panel p-3'>
							<div className='flex min-w-0 items-center gap-2'>
								<Input
									value={selectedColumn.label ?? formatColumnLabel(selectedColumn.key)}
									onChange={(event) => setColumnLabel(selectedColumn.key, event.target.value)}
									aria-label={`Display label for ${selectedColumn.key}`}
									size={Math.max(
										8,
										Math.min(
											32,
											(selectedColumn.label ?? formatColumnLabel(selectedColumn.key)).length + 1,
										),
									)}
									className='h-7 w-auto min-w-20 max-w-full rounded-none border-0 border-b border-transparent bg-transparent dark:bg-transparent px-0 text-sm font-medium shadow-none hover:bg-accent/30 focus-visible:border-primary focus-visible:ring-0'
									disabled={isSaving}
								/>
								<code className='text-[10px] text-muted-foreground'>{selectedColumn.key}</code>
							</div>
							{selectedFormattableColumn && (
								<ColumnRuleRow
									label={selectedFormattableColumn.label}
									columnType={selectedFormattableColumn.type}
									rule={formatDraft[selectedFormattableColumn.column]}
									onChange={(rule) => setColumnRule(selectedFormattableColumn.column, rule)}
								/>
							)}
						</section>
					)}
				</>
			) : (
				<ColumnFormattingTabs
					columns={formattableColumns}
					activeColumnKey={activeFormattingColumnKey}
					onColumnChange={setSelectedColumnKey}
					formats={formatDraft}
					onRuleChange={setColumnRule}
				/>
			)}

			{error && <p className='text-xs text-destructive'>{error}</p>}

			<DialogFooter className='shrink-0'>
				<Button type='button' variant='ghost' className='rounded-full border' onClick={onCancel}>
					Cancel
				</Button>
				<Button
					variant='primary-gradient'
					type='submit'
					className='rounded-full'
					isLoading={isSaving}
					disabled={isSaving}
				>
					Save
				</Button>
			</DialogFooter>
		</form>
	);
}

function ColumnFormattingTabs({
	columns,
	activeColumnKey,
	onColumnChange,
	formats,
	onRuleChange,
}: {
	columns: FormattableColumn[];
	activeColumnKey?: string;
	onColumnChange: (column: string) => void;
	formats: ColumnConditionalFormats;
	onRuleChange: (column: string, rule: ConditionalFormatRule | undefined) => void;
}) {
	const activeColumn = columns.find(({ column }) => column === activeColumnKey);
	if (!activeColumn) {
		return <p className='text-sm text-muted-foreground'>No columns support conditional formatting.</p>;
	}

	return (
		<section className='flex min-w-0 flex-col'>
			<div className='min-w-0 overflow-x-auto border-b border-border'>
				<TabBar
					tabs={columns.map(({ column, label }) => ({ id: column, label }))}
					activeTab={activeColumn.column}
					onTabChange={onColumnChange}
					idBase='table-format-columns'
					className='min-w-max overflow-x-auto overflow-y-hidden'
					label='Table columns'
				/>
			</div>
			<TabPanel
				key={activeColumn.column}
				idBase='table-format-columns'
				tabId={activeColumn.column}
				className='mt-3 flex flex-col gap-3 rounded-xl bg-panel p-3'
			>
				<div className='flex items-baseline gap-2'>
					<h3 className='text-sm font-medium text-foreground'>{activeColumn.label}</h3>
					<code className='text-[10px] text-muted-foreground'>{activeColumn.column}</code>
				</div>
				<ColumnRuleRow
					label={activeColumn.label}
					columnType={activeColumn.type}
					rule={formats[activeColumn.column]}
					onChange={(rule) => onRuleChange(activeColumn.column, rule)}
				/>
			</TabPanel>
		</section>
	);
}

function TablePreviewEditor({
	columns,
	data,
	formats,
	onChange,
	selectedColumnKey,
	onSelectColumn,
	disabled,
	canReorder,
}: {
	columns: EditableColumn[];
	data: Record<string, unknown>[];
	formats: ColumnConditionalFormats;
	onChange: (columns: EditableColumn[]) => void;
	selectedColumnKey?: string;
	onSelectColumn: (column: string) => void;
	disabled: boolean;
	canReorder: boolean;
}) {
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	const handleDragEnd = ({ active, over }: DragEndEvent) => {
		if (!canReorder || !over || active.id === over.id) {
			return;
		}
		const from = columns.findIndex(({ key }) => key === active.id);
		const to = columns.findIndex(({ key }) => key === over.id);
		if (from === -1 || to === -1) {
			return;
		}
		onChange(arrayMove(columns, from, to));
	};

	const previewRows = data.slice(0, 8);
	const cellBackground = useMemo(() => createCellBackgroundResolver(data, formats), [data, formats]);

	return (
		<DndContext sensors={sensors} collisionDetection={closestCenter} onDragEnd={handleDragEnd}>
			<div className='w-full min-w-0 max-w-full overflow-x-auto rounded-lg border border-border/70 bg-background'>
				<SortableContext items={columns.map(({ key }) => key)} strategy={horizontalListSortingStrategy}>
					<div className='flex w-max min-w-full items-stretch'>
						{columns.map((column) => (
							<SortablePreviewColumn
								key={column.key}
								column={column}
								rows={previewRows}
								cellBackground={cellBackground}
								selected={selectedColumnKey === column.key}
								onSelect={() => onSelectColumn(column.key)}
								disabled={disabled}
								canReorder={canReorder}
							/>
						))}
					</div>
				</SortableContext>
			</div>
		</DndContext>
	);
}

function SortablePreviewColumn({
	column,
	rows,
	cellBackground,
	selected,
	onSelect,
	disabled,
	canReorder,
}: {
	column: EditableColumn;
	rows: Record<string, unknown>[];
	cellBackground: ((column: string, value: unknown) => string | undefined) | undefined;
	selected: boolean;
	onSelect: () => void;
	disabled: boolean;
	canReorder: boolean;
}) {
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: column.key,
		disabled: disabled || !canReorder,
	});
	const defaultLabel = formatColumnLabel(column.key);
	const displayLabel = column.label?.trim() || defaultLabel;

	return (
		<div
			ref={setNodeRef}
			style={{ transform: CSS.Transform.toString(transform), transition }}
			className={`min-w-32 max-w-40 flex-1 border-r border-border/70 bg-background last:border-r-0 ${
				isDragging ? 'relative z-10 opacity-80 shadow-lg' : ''
			}`}
		>
			<div
				className={`flex min-h-10 items-center gap-1 border-b border-border/50 px-1 py-0.5 ${
					selected ? 'bg-accent shadow-[inset_0_2px_0_var(--primary)]' : 'bg-panel'
				}`}
			>
				{canReorder ? (
					<button
						ref={setActivatorNodeRef}
						type='button'
						aria-label={`Reorder ${column.key}`}
						className='flex size-6 shrink-0 cursor-grab touch-none items-center justify-center rounded-md text-muted-foreground/50 transition-colors hover:bg-accent/60 hover:text-foreground active:cursor-grabbing disabled:cursor-default'
						disabled={disabled}
						{...attributes}
						{...listeners}
					>
						<GripVertical className='size-3.5' />
					</button>
				) : (
					<span className='size-1' />
				)}
				<span className='flex min-w-0 flex-1 flex-col px-2 py-1'>
					<span className='truncate text-xs font-semibold tracking-tight text-foreground'>
						{displayLabel}
					</span>
					{displayLabel !== column.key ? (
						<span className='truncate font-mono text-[9px] leading-3 text-muted-foreground/70'>
							{column.key}
						</span>
					) : null}
				</span>
				<button
					type='button'
					aria-label={`Edit ${column.key}`}
					title={`Edit ${displayLabel}`}
					aria-pressed={selected}
					className='flex size-7 shrink-0 items-center justify-center rounded-md text-muted-foreground transition-colors hover:bg-accent hover:text-foreground aria-pressed:bg-accent aria-pressed:text-foreground'
					onClick={onSelect}
					disabled={disabled}
				>
					<Pencil className='size-3' />
				</button>
			</div>
			{rows.length > 0 ? (
				rows.map((row, rowIndex) => {
					const value = row[column.key];
					return (
						<div
							key={rowIndex}
							className='flex h-7 items-center truncate border-t border-border/50 px-2 font-mono text-[11px]'
							style={{ backgroundColor: cellBackground?.(column.key, value) }}
							title={formatCellValue(value)}
						>
							{value === null || value === undefined ? (
								<span className='text-muted-foreground'>NULL</span>
							) : (
								formatCellValue(value)
							)}
						</div>
					);
				})
			) : (
				<div className='flex h-14 items-center justify-center border-t border-border/50 text-xs text-muted-foreground'>
					—
				</div>
			)}
		</div>
	);
}

interface ColumnRuleRowProps {
	label: string;
	columnType: FormattableColumnType;
	rule: ConditionalFormatRule | undefined;
	onChange: (rule: ConditionalFormatRule | undefined) => void;
}

function ColumnRuleRow({ label, columnType, rule, onChange }: ColumnRuleRowProps) {
	const kind: RuleKind = rule?.type ?? 'none';
	const availableKinds = RULE_KINDS_BY_TYPE[columnType];

	const handleKindChange = (value: RuleKind) => {
		onChange(defaultRuleForKind(value));
	};

	return (
		<div role='group' aria-label={`Conditional formatting for ${label}`} className='flex min-w-0 flex-col gap-1'>
			<span className='text-xs text-muted-foreground'>Conditional formatting</span>
			<div className='flex min-w-0 flex-wrap items-center gap-2 sm:flex-nowrap'>
				<Select value={kind} onValueChange={(value) => handleKindChange(value as RuleKind)}>
					<SelectTrigger className='h-8 w-44 shrink-0 bg-background sm:w-56 [&_svg]:text-foreground! [&_svg]:opacity-100!'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent className='bg-background [&_svg]:text-foreground! [&_svg]:opacity-100!'>
						<SelectItem value='none'>None</SelectItem>
						{availableKinds.map((option) => (
							<SelectItem key={option} value={option}>
								{RULE_KIND_LABELS[option]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>

				{rule?.type === 'color-scale' && (
					<>
						<ColorScaleRuleEditor label={label} rule={rule} onChange={onChange} />
						<ColorScalePreview label={label} rule={rule} />
					</>
				)}

				{rule?.type === 'threshold' && (
					<div className='flex min-w-0 items-center gap-2'>
						<ColorSwatch
							ariaLabel={`Threshold color for ${label}`}
							value={toHexColor(rule.color, DEFAULT_THRESHOLD_HEX)}
							onChange={(color) => onChange({ ...rule, color })}
						/>
						<Select
							value={rule.operator}
							onValueChange={(operator) => onChange({ ...rule, operator: operator as ThresholdOperator })}
						>
							<SelectTrigger className='w-16 bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent className='bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								{OPERATOR_OPTIONS.map((option) => (
									<SelectItem key={option.value} value={option.value}>
										{option.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Input
							type='number'
							value={Number.isFinite(rule.value) ? rule.value : 0}
							onChange={(e) => onChange({ ...rule, value: Number(e.target.value) })}
							className='h-8 w-24 bg-panel'
							aria-label={`Threshold value for ${label}`}
						/>
					</div>
				)}

				{rule?.type === 'boolean' && (
					<div className='flex min-w-0 items-center gap-4'>
						<label className='flex items-center gap-2 text-xs text-muted-foreground'>
							True
							<ColorSwatch
								ariaLabel={`True color for ${label}`}
								value={toHexColor(rule.trueColor, DEFAULT_TRUE_HEX)}
								onChange={(color) => onChange({ ...rule, trueColor: color })}
							/>
						</label>
						<label className='flex items-center gap-2 text-xs text-muted-foreground'>
							False
							<ColorSwatch
								ariaLabel={`False color for ${label}`}
								value={toHexColor(rule.falseColor, DEFAULT_FALSE_HEX)}
								onChange={(color) => onChange({ ...rule, falseColor: color })}
							/>
						</label>
					</div>
				)}

				{rule?.type === 'string' && (
					<div className='flex min-w-0 flex-1 items-center gap-2'>
						<Select
							value={rule.operator}
							onValueChange={(operator) => onChange(withStringOperator(rule, operator as StringOperator))}
						>
							<SelectTrigger className='w-28 bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								<SelectValue />
							</SelectTrigger>
							<SelectContent className='bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
								{STRING_OPERATOR_OPTIONS.map((option) => (
									<SelectItem key={option.value} value={option.value}>
										{option.label}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
						<Input
							value={stringValueToText(rule.value)}
							onChange={(e) =>
								onChange({ ...rule, value: textToStringValue(rule.operator, e.target.value) })
							}
							placeholder={rule.operator === 'in' ? 'value1, value2' : 'value'}
							className='h-8 flex-1 bg-panel'
							aria-label={`Match value for ${label}`}
						/>
						<ColorSwatch
							ariaLabel={`String color for ${label}`}
							value={toHexColor(rule.color, DEFAULT_THRESHOLD_HEX)}
							onChange={(color) => onChange({ ...rule, color })}
						/>
					</div>
				)}
			</div>
		</div>
	);
}

function ColorScalePreview({ label, rule }: { label: string; rule: ColorScaleRule }) {
	const { minColor, maxColor } = getColorScaleEndpoints(rule);

	return (
		<span
			role='img'
			aria-label={`Color scale preview for ${label}`}
			className='h-3 max-w-70 flex-1 overflow-hidden rounded-full'
			style={{
				backgroundColor: 'var(--background)',
				backgroundImage: `linear-gradient(to right, ${minColor}, ${maxColor})`,
			}}
		/>
	);
}

function ColorScaleRuleEditor({
	label,
	rule,
	onChange,
}: {
	label: string;
	rule: ColorScaleRule;
	onChange: (rule: ConditionalFormatRule) => void;
}) {
	return (
		<div className='flex min-w-0 items-center gap-2'>
			<ColorSwatch
				ariaLabel={`Color scale color for ${label}`}
				value={toHexColor(rule.color ?? rule.maxColor ?? rule.minColor, DEFAULT_SCALE_HEX)}
				onChange={(color) => onChange({ type: 'color-scale', color, min: rule.min, max: rule.max })}
			/>
		</div>
	);
}

function defaultRuleForKind(kind: RuleKind): ConditionalFormatRule | undefined {
	switch (kind) {
		case 'none':
			return undefined;
		case 'color-scale':
			return { type: 'color-scale' };
		case 'threshold':
			return { type: 'threshold', operator: '>=', value: 0, color: DEFAULT_THRESHOLD_COLOR };
		case 'boolean':
			return { type: 'boolean', trueColor: DEFAULT_TRUE_COLOR, falseColor: DEFAULT_FALSE_COLOR };
		case 'string':
			return { type: 'string', operator: 'equals', value: '', color: DEFAULT_THRESHOLD_COLOR };
	}
}

function withStringOperator(rule: StringRule, operator: StringOperator): StringRule {
	if (operator === 'in') {
		const value = Array.isArray(rule.value) ? rule.value : textToStringValue('in', String(rule.value ?? ''));
		return { ...rule, operator, value };
	}
	const value = Array.isArray(rule.value) ? rule.value.join(', ') : rule.value;
	return { ...rule, operator, value };
}

function stringValueToText(value: string | string[]): string {
	return Array.isArray(value) ? value.join(', ') : value;
}

function textToStringValue(operator: StringOperator, text: string): string | string[] {
	if (operator !== 'in') {
		return text;
	}
	return text
		.split(',')
		.map((entry) => entry.trim())
		.filter((entry) => entry.length > 0);
}

function ColorSwatch({
	ariaLabel,
	value,
	onChange,
}: {
	ariaLabel: string;
	value: string;
	onChange: (color: string) => void;
}) {
	return (
		<label
			className='relative flex size-8 shrink-0 cursor-pointer items-center justify-center rounded-full border-[3px] bg-background text-foreground outline outline-1 outline-border/70 transition-colors hover:bg-accent has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-ring has-[:focus-visible]:ring-offset-2'
			style={{ borderColor: value }}
		>
			<Pipette className='size-3.5' aria-hidden='true' />
			<input
				type='color'
				aria-label={ariaLabel}
				value={value}
				onChange={(e) => onChange(e.target.value)}
				className='absolute inset-0 size-full cursor-pointer opacity-0'
			/>
		</label>
	);
}

function toHexColor(color: string | undefined, fallback: string): string {
	return (color ? colorToHex(color) : null) ?? fallback;
}
