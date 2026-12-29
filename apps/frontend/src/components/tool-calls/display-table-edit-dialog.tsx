import { colorToHex, DEFAULT_THRESHOLD_COLOR, getColorScaleEndpoints } from '@nao/shared/conditional-formatting';
import { formatColumnLabel, getColumnLabel, getFormattableColumnType } from '@nao/shared/story-table-utils';
import { Pipette } from 'lucide-react';
import { useMemo, useState } from 'react';
import { Button } from '../ui/button';
import { Input } from '../ui/input';
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '../ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '../ui/select';
import { TabBar, TabPanel } from '../ui/tab-bar';
import type {
	ColumnConditionalFormats,
	ColorScaleRule,
	ConditionalFormatRule,
	StringOperator,
	StringRule,
	ThresholdOperator,
} from '@nao/shared/conditional-formatting';
import type { FormattableColumnType } from '@nao/shared/story-table-utils';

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

/** Presentational dialog for editing table conditional formatting. */
export function TableFormatEditDialog({
	open,
	onOpenChange,
	description = 'Apply conditional formatting to table columns.',
	...form
}: TableFormatEditDialogProps) {
	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='min-w-0 max-h-[90vh] overflow-x-hidden overflow-y-auto sm:max-w-xl'>
				<DialogHeader>
					<DialogTitle>Conditional formatting</DialogTitle>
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

interface FormattableColumn {
	column: string;
	label: string;
	type: FormattableColumnType;
}

interface TableFormatEditFormProps {
	columns: string[];
	columnLabels?: Record<string, string>;
	data: Record<string, unknown>[];
	formats: ColumnConditionalFormats;
	onSave: (formats: ColumnConditionalFormats) => Promise<void>;
	isSaving?: boolean;
	onCancel: () => void;
	onSaved: () => void;
}

function TableFormatEditForm({
	columns,
	columnLabels,
	data,
	formats,
	onSave,
	isSaving = false,
	onCancel,
	onSaved,
}: TableFormatEditFormProps) {
	const [formatDraft, setFormatDraft] = useState(formats);
	const [selectedColumnKey, setSelectedColumnKey] = useState<string>();
	const [error, setError] = useState<string | null>(null);

	const formattableColumns = useMemo(
		() =>
			columns
				.map((key) => ({
					column: key,
					label: getColumnLabel(key, columnLabels) ?? formatColumnLabel(key),
					type: getFormattableColumnType(data, key),
				}))
				.filter((entry): entry is FormattableColumn => entry.type !== null),
		[columnLabels, columns, data],
	);
	const activeFormattingColumnKey = selectedColumnKey ?? formattableColumns[0]?.column;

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
			await onSave(formatDraft);
			onSaved();
		} catch (err) {
			setError(err instanceof Error ? err.message : 'Failed to update table.');
		}
	};

	return (
		<form onSubmit={handleSubmit} className='flex min-w-0 max-w-full flex-col gap-3'>
			<ColumnFormattingTabs
				columns={formattableColumns}
				activeColumnKey={activeFormattingColumnKey}
				onColumnChange={setSelectedColumnKey}
				formats={formatDraft}
				onRuleChange={setColumnRule}
			/>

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

	const tabs = columns.map(({ column, label }, index) => ({
		id: `column-${index}`,
		label,
		column,
	}));
	const activeTabId = tabs.find(({ column }) => column === activeColumn.column)?.id;
	if (!activeTabId) {
		return null;
	}

	return (
		<section className='flex min-w-0 flex-col'>
			<div className='min-w-0 overflow-x-auto border-b border-border'>
				<TabBar
					tabs={tabs}
					activeTab={activeTabId}
					onTabChange={(tabId) => {
						const column = tabs.find(({ id }) => id === tabId)?.column;
						if (column !== undefined) {
							onColumnChange(column);
						}
					}}
					idBase='table-format-columns'
					className='min-w-max overflow-x-auto overflow-y-hidden'
					label='Table columns'
				/>
			</div>
			<TabPanel
				key={activeColumn.column}
				idBase='table-format-columns'
				tabId={activeTabId}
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
						<span className='flex items-center gap-2 text-xs text-muted-foreground'>
							True
							<ColorSwatch
								ariaLabel={`True color for ${label}`}
								value={toHexColor(rule.trueColor, DEFAULT_TRUE_HEX)}
								onChange={(color) => onChange({ ...rule, trueColor: color })}
							/>
						</span>
						<span className='flex items-center gap-2 text-xs text-muted-foreground'>
							False
							<ColorSwatch
								ariaLabel={`False color for ${label}`}
								value={toHexColor(rule.falseColor, DEFAULT_FALSE_HEX)}
								onChange={(color) => onChange({ ...rule, falseColor: color })}
							/>
						</span>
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
