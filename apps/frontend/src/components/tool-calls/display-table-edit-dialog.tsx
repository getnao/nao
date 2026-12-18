import { closestCenter, DndContext, KeyboardSensor, PointerSensor, useSensor, useSensors } from '@dnd-kit/core';
import {
	arrayMove,
	horizontalListSortingStrategy,
	SortableContext,
	sortableKeyboardCoordinates,
	useSortable,
} from '@dnd-kit/sortable';
import { CSS } from '@dnd-kit/utilities';
import { colorToHex, createCellBackgroundResolver, DEFAULT_THRESHOLD_COLOR } from '@nao/shared/conditional-formatting';
import { formatCellValue, formatColumnLabel, getFormattableColumnType } from '@nao/shared/story-table-utils';
import { GripVertical, Pencil } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import type { DragEndEvent } from '@dnd-kit/core';
import type {
	ColumnConditionalFormats,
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
			<DialogContent className='min-w-0 overflow-x-hidden sm:max-w-4xl max-h-[90vh] overflow-y-auto'>
				<DialogHeader>
					<DialogTitle>Edit table</DialogTitle>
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

interface TableFormatEditFormProps {
	columns: string[];
	editableColumns?: EditableColumn[];
	data: Record<string, unknown>[];
	formats: ColumnConditionalFormats;
	onSave: (formats: ColumnConditionalFormats, columns?: EditableColumn[]) => Promise<void>;
	isSaving?: boolean;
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
	onCancel,
	onSaved,
}: TableFormatEditFormProps) {
	const [formatDraft, setFormatDraft] = useState(formats);
	const [columnDraft, setColumnDraft] = useState(editableColumns);
	const [error, setError] = useState<string | null>(null);

	const formattableColumns = useMemo(() => {
		const editable = columnDraft ?? columns.map((key) => ({ key, label: undefined }));

		return editable
			.map(({ key, label }) => ({
				column: key,
				label: label?.trim() || formatColumnLabel(key),
				type: getFormattableColumnType(data, key),
			}))
			.filter(
				(
					entry,
				): entry is {
					column: string;
					label: string;
					type: FormattableColumnType;
				} => entry.type !== null,
			);
	}, [columnDraft, columns, data]);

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

	const handleSubmit = async (event: React.FormEvent) => {
		event.preventDefault();
		try {
			await onSave(
				formatDraft,
				columnDraft?.map(({ key, label }) => ({
					key,
					...(label?.trim() ? { label: label.trim() } : {}),
				})),
			);
			onSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to update table.');
		}
	};

	return (
		<form onSubmit={handleSubmit} className='flex min-w-0 max-w-full flex-col gap-3'>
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
						disabled={isSaving}
					/>
				</section>
			)}
			<section className='flex flex-col gap-2'>
				{columnDraft && <h3 className='text-sm font-medium text-foreground'>Conditional formatting</h3>}
				{formattableColumns.length === 0 ? (
					<p className='text-sm text-muted-foreground'>No columns available to format.</p>
				) : (
					formattableColumns.map(({ column, label, type }) => (
						<ColumnRuleRow
							key={column}
							column={column}
							label={label}
							columnType={type}
							rule={formatDraft[column]}
							onChange={(rule) => setColumnRule(column, rule)}
						/>
					))
				)}
			</section>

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

function TablePreviewEditor({
	columns,
	data,
	formats,
	onChange,
	disabled,
}: {
	columns: EditableColumn[];
	data: Record<string, unknown>[];
	formats: ColumnConditionalFormats;
	onChange: (columns: EditableColumn[]) => void;
	disabled: boolean;
}) {
	const sensors = useSensors(
		useSensor(PointerSensor, { activationConstraint: { distance: 4 } }),
		useSensor(KeyboardSensor, { coordinateGetter: sortableKeyboardCoordinates }),
	);

	const handleDragEnd = ({ active, over }: DragEndEvent) => {
		if (!over || active.id === over.id) {
			return;
		}
		const from = columns.findIndex(({ key }) => key === active.id);
		const to = columns.findIndex(({ key }) => key === over.id);
		if (from === -1 || to === -1) {
			return;
		}
		onChange(arrayMove(columns, from, to));
	};

	const updateLabel = (key: string, label: string) => {
		onChange(columns.map((column) => (column.key === key ? { ...column, label } : column)));
	};
	const previewRows = data.slice(0, 3);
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
								disabled={disabled}
								onLabelChange={(label) => updateLabel(column.key, label)}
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
	disabled,
	onLabelChange,
}: {
	column: EditableColumn;
	rows: Record<string, unknown>[];
	cellBackground: ((column: string, value: unknown) => string | undefined) | undefined;
	disabled: boolean;
	onLabelChange: (label: string) => void;
}) {
	const { attributes, listeners, setNodeRef, setActivatorNodeRef, transform, transition, isDragging } = useSortable({
		id: column.key,
		disabled,
	});
	const defaultLabel = formatColumnLabel(column.key);
	const displayLabel = column.label?.trim() || defaultLabel;
	const [isEditingLabel, setIsEditingLabel] = useState(false);
	const [labelDraft, setLabelDraft] = useState(displayLabel);

	const startEditingLabel = () => {
		setLabelDraft(displayLabel);
		setIsEditingLabel(true);
	};

	const commitLabel = () => {
		const label = labelDraft.trim();
		onLabelChange(label && label !== column.key && label !== defaultLabel ? label : '');
		setIsEditingLabel(false);
	};

	return (
		<div
			ref={setNodeRef}
			style={{ transform: CSS.Transform.toString(transform), transition }}
			className={`min-w-32 max-w-40 flex-1 border-r border-border/70 bg-background last:border-r-0 ${
				isDragging ? 'relative z-10 opacity-80 shadow-lg' : ''
			}`}
		>
			<div className='flex min-h-10 items-center gap-1 border-b border-border/50 bg-gradient-to-b from-panel to-panel/70 px-1 py-0.5'>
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
				{isEditingLabel ? (
					<Input
						autoFocus
						value={labelDraft}
						onChange={(event) => {
							setLabelDraft(event.target.value);
							onLabelChange(event.target.value);
						}}
						onBlur={commitLabel}
						onKeyDown={(event) => {
							if (event.key === 'Enter') {
								event.preventDefault();
								event.currentTarget.blur();
							}
							if (event.key === 'Escape') {
								event.preventDefault();
								setLabelDraft(displayLabel);
								setIsEditingLabel(false);
							}
						}}
						aria-label={`Display label for ${column.key}`}
						className='h-7 min-w-20 border-primary/30 bg-background/90 px-2 text-xs font-semibold shadow-sm'
						disabled={disabled}
					/>
				) : (
					<button
						type='button'
						aria-label={`Rename ${column.key}`}
						title={`Rename ${column.key}`}
						className='group/label flex min-w-0 flex-1 items-center justify-between gap-1 rounded-md px-2 py-1 text-left transition-colors hover:bg-accent/60'
						onClick={startEditingLabel}
						disabled={disabled}
					>
						<span className='flex min-w-0 flex-col'>
							<span className='truncate text-xs font-semibold tracking-tight text-foreground'>
								{displayLabel}
							</span>
							{displayLabel !== column.key ? (
								<span className='truncate font-mono text-[9px] leading-3 text-muted-foreground/70'>
									{column.key}
								</span>
							) : null}
						</span>
						<Pencil className='size-3 shrink-0 text-muted-foreground opacity-0 transition-opacity group-hover/label:opacity-100 group-focus-visible/label:opacity-100' />
					</button>
				)}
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
	column: string;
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
		<div className='flex flex-col gap-2 rounded-md border border-border/60 p-2'>
			<div className='grid grid-cols-[1fr_auto] items-center gap-2'>
				<span className='truncate text-sm font-medium text-foreground'>{label}</span>
				<Select value={kind} onValueChange={(value) => handleKindChange(value as RuleKind)}>
					<SelectTrigger className='w-36 bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
						<SelectValue />
					</SelectTrigger>
					<SelectContent className='bg-panel [&_svg]:text-foreground! [&_svg]:opacity-100!'>
						<SelectItem value='none'>None</SelectItem>
						{availableKinds.map((option) => (
							<SelectItem key={option} value={option}>
								{RULE_KIND_LABELS[option]}
							</SelectItem>
						))}
					</SelectContent>
				</Select>
			</div>

			{rule?.type === 'color-scale' && (
				<div className='flex items-center gap-2 pl-0.5'>
					<span className='text-xs text-muted-foreground'>Color</span>
					<ColorSwatch
						ariaLabel={`Color scale color for ${label}`}
						value={toHexColor(rule.color ?? rule.maxColor ?? rule.minColor, DEFAULT_SCALE_HEX)}
						onChange={(color) => onChange({ type: 'color-scale', color, min: rule.min, max: rule.max })}
					/>
				</div>
			)}

			{rule?.type === 'threshold' && (
				<div className='flex items-center gap-2 pl-0.5'>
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
					<ColorSwatch
						ariaLabel={`Threshold color for ${label}`}
						value={toHexColor(rule.color, DEFAULT_THRESHOLD_HEX)}
						onChange={(color) => onChange({ ...rule, color })}
					/>
				</div>
			)}

			{rule?.type === 'boolean' && (
				<div className='flex items-center gap-4 pl-0.5'>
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
				<div className='flex items-center gap-2 pl-0.5'>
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
						onChange={(e) => onChange({ ...rule, value: textToStringValue(rule.operator, e.target.value) })}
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
		<input
			type='color'
			aria-label={ariaLabel}
			value={value}
			onChange={(e) => onChange(e.target.value)}
			className='h-8 w-8 cursor-pointer overflow-hidden rounded-lg border-none bg-transparent p-0 [&::-moz-color-swatch]:rounded-lg [&::-moz-color-swatch]:border-none [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-lg [&::-webkit-color-swatch]:border-none'
		/>
	);
}

function toHexColor(color: string | undefined, fallback: string): string {
	return (color ? colorToHex(color) : null) ?? fallback;
}
