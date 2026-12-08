import { formatLocaleText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { LocalizedText } from '@/contexts/locale.provider';
import { ROLE_LIMITS, STORY_TEXT_ROLE_LABELS, STORY_TEXT_ROLES } from '@nao/shared/story-theme-typography';
import { Italic } from 'lucide-react';
import { useState } from 'react';
import type { StoryTextRole, StoryTextRoleStyle, StoryTypography } from '@nao/shared/story-theme-typography';
import type { StoryTheme } from '@nao/shared/story-theme';
import type { CSSProperties } from 'react';

import { Input } from '@/components/ui/input';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { cn } from '@/lib/utils';

const FONT_OPTIONS = [
	{ value: 'heading', label: 'Heading' },
	{ value: 'body', label: 'Body' },
] as const;
const WEIGHT_OPTIONS = [300, 400, 500, 600, 700, 800].map((weight) => ({ value: weight, label: String(weight) }));
const CASE_OPTIONS = [
	{ value: 'none', label: 'As written' },
	{ value: 'uppercase', label: 'UPPERCASE' },
	{ value: 'capitalize', label: 'Capitalize' },
	{ value: 'lowercase', label: 'lowercase' },
] as const;
const SAMPLE_FONT_SIZE = 15;
const GRID_CLASS = 'grid grid-cols-[minmax(0,1fr)_6.5rem_5rem_7.5rem_2.25rem_4.5rem_4.5rem] items-center gap-2';

interface StoryThemeTypographyEditorProps {
	theme: StoryTheme;
	onChange: (typography: StoryTypography) => void;
}

/** One row per text role, each previewed in its own voice, so the admin sees what a change does as they make it. */
export function StoryThemeTypographyEditor({ theme, onChange }: StoryThemeTypographyEditorProps) {
	const { typography } = theme.text;
	const updateRole = (role: StoryTextRole, patch: Partial<StoryTextRoleStyle>) =>
		onChange({ ...typography, [role]: { ...typography[role], ...patch } });

	return (
		<div className='flex flex-col gap-2 overflow-x-auto'>
			<div className={cn(GRID_CLASS, 'min-w-[44rem] text-xs text-muted-foreground')}>
				<span><LocalizedText text={"Role"} /></span>
				<span><LocalizedText text={"Font"} /></span>
				<span><LocalizedText text={"Weight"} /></span>
				<span><LocalizedText text={"Case"} /></span>
				<span><LocalizedText text={"Italic"} /></span>
				<span><LocalizedText text={"Spacing"} /></span>
				<span><LocalizedText text={"Size"} /></span>
			</div>
			{STORY_TEXT_ROLES.map((role) => (
				<TypographyRow
					key={role}
					role={role}
					style={typography[role]}
					theme={theme}
					onChange={(patch) => updateRole(role, patch)}
				/>
			))}
		</div>
	);
}

interface TypographyRowProps {
	role: StoryTextRole;
	style: StoryTextRoleStyle;
	theme: StoryTheme;
	onChange: (patch: Partial<StoryTextRoleStyle>) => void;
}

function TypographyRow({ role, style, theme, onChange }: TypographyRowProps) {
	const { t: translateSettingsTemplate } = useLocale();
	const { label, description, sample } = STORY_TEXT_ROLE_LABELS[role];
	return (
		<div className={cn(GRID_CLASS, 'min-w-[44rem] border-t pt-2')}>
			<div className='min-w-0'>
				<p className='truncate leading-tight' style={sampleStyle(style, theme)} title={description}>
					{sample}
				</p>
				<p className='truncate text-xs text-muted-foreground'>{label}</p>
			</div>
			<CompactSelect
				label={formatLocaleText(translateSettingsTemplate, "{0} font", [label])}
				value={style.font}
				options={FONT_OPTIONS}
				onChange={(font) => onChange({ font })}
			/>
			<CompactSelect
				label={formatLocaleText(translateSettingsTemplate, "{0} weight", [label])}
				value={style.weight}
				options={WEIGHT_OPTIONS}
				onChange={(weight) => onChange({ weight })}
			/>
			<CompactSelect
				label={formatLocaleText(translateSettingsTemplate, "{0} case", [label])}
				value={style.case}
				options={CASE_OPTIONS}
				onChange={(textCase) => onChange({ case: textCase })}
			/>
			<button
				type='button'
				aria-label={formatLocaleText(translateSettingsTemplate, "{0} in italics", [label])}
				aria-pressed={style.italic}
				onClick={() => onChange({ italic: !style.italic })}
				className={cn(
					'flex size-9 items-center justify-center rounded-md border text-muted-foreground transition-colors hover:text-foreground',
					style.italic && 'border-foreground/40 bg-muted text-foreground',
				)}
			>
				<Italic className='size-3.5' />
			</button>
			<CompactNumber
				label={formatLocaleText(translateSettingsTemplate, "{0} letter spacing (em)", [label])}
				value={style.tracking}
				onChange={(tracking) => onChange({ tracking })}
				{...ROLE_LIMITS.tracking}
				step={0.01}
			/>
			<CompactNumber
				label={formatLocaleText(translateSettingsTemplate, "{0} size multiplier", [label])}
				value={style.size}
				onChange={(size) => onChange({ size })}
				{...ROLE_LIMITS.size}
				step={0.05}
			/>
		</div>
	);
}

function sampleStyle(style: StoryTextRoleStyle, theme: StoryTheme): CSSProperties {
	return {
		fontSize: `${SAMPLE_FONT_SIZE * style.size}px`,
		fontFamily: style.font === 'heading' ? theme.text.headingFont : theme.text.bodyFont,
		fontWeight: style.weight,
		fontStyle: style.italic ? 'italic' : 'normal',
		textTransform: style.case,
		letterSpacing: `${style.tracking}em`,
	};
}

interface CompactSelectProps<Value extends string | number> {
	label: string;
	value: Value;
	options: readonly { value: Value; label: string }[];
	onChange: (value: Value) => void;
}

function CompactSelect<Value extends string | number>({ label, value, options, onChange }: CompactSelectProps<Value>) {
	return (
		<Select
			value={String(value)}
			onValueChange={(next) => {
				const option = options.find((candidate) => String(candidate.value) === next);
				if (option) {
					onChange(option.value);
				}
			}}
		>
			<SelectTrigger className='w-full' aria-label={label}>
				<SelectValue />
			</SelectTrigger>
			<SelectContent>
				{options.map((option) => (
					<SelectItem key={option.value} value={String(option.value)}>
						{option.label}
					</SelectItem>
				))}
			</SelectContent>
		</Select>
	);
}

interface CompactNumberProps {
	label: string;
	value: number;
	onChange: (value: number) => void;
	min: number;
	max: number;
	step: number;
}

function CompactNumber({ label, value, onChange, min, max, step }: CompactNumberProps) {
	const [draft, setDraft] = useState<string | null>(null);

	const commit = (raw: string) => {
		setDraft(raw);
		const next = Number(raw);
		if (raw.trim() !== '' && !Number.isNaN(next) && next >= min && next <= max) {
			onChange(next);
		}
	};

	return (
		<Input
			type='number'
			value={draft ?? String(value)}
			min={min}
			max={max}
			step={step}
			onFocus={() => setDraft(String(value))}
			onChange={(event) => commit(event.target.value)}
			onBlur={() => setDraft(null)}
			className='w-full px-2'
			aria-label={label}
		/>
	);
}
