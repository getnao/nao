import { HEX_COLOR } from '@nao/shared/story-theme';
import { readableInkFor } from '@nao/shared/story-theme-contrast';
import { Check } from 'lucide-react';
import { useEffect, useMemo, useState } from 'react';

import { Input } from '../ui/input';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { cn } from '@/lib/utils';

const BASIC_COLORS = [
	'#ef4444',
	'#f97316',
	'#f59e0b',
	'#eab308',
	'#84cc16',
	'#22c55e',
	'#14b8a6',
	'#06b6d4',
	'#3b82f6',
	'#6366f1',
	'#8b5cf6',
	'#d946ef',
	'#ec4899',
	'#f43f5e',
	'#991b1b',
	'#9a3412',
	'#854d0e',
	'#166534',
	'#115e59',
	'#1e40af',
	'#5b21b6',
	'#9d174d',
	'#111827',
	'#4b5563',
	'#9ca3af',
	'#d1d5db',
	'#e5e7eb',
	'#ffffff',
];

interface SeriesColorPickerProps {
	value: string;
	palette: string[];
	onChange: (color: string) => void;
}

/** Swatch picker for a chart series: the appearance chart palette first, then basic colours and a custom hex. */
export function SeriesColorPicker({ value, palette, onChange }: SeriesColorPickerProps) {
	const [open, setOpen] = useState(false);
	const paletteColors = useMemo(() => uniqueColors(palette), [palette]);
	const basicColors = useMemo(() => uniqueColors(BASIC_COLORS, paletteColors), [paletteColors]);

	const pick = (color: string) => {
		onChange(color);
		setOpen(false);
	};

	return (
		<Popover open={open} onOpenChange={setOpen}>
			<PopoverTrigger asChild>
				<button
					type='button'
					aria-label='Series color'
					title={value}
					className='size-8 shrink-0 cursor-pointer rounded-lg border border-black/10 shadow-xs transition-shadow hover:ring-2 hover:ring-border focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:border-white/15'
					style={{ backgroundColor: value }}
				/>
			</PopoverTrigger>
			<PopoverContent align='end' className='flex w-64 flex-col gap-3 p-3'>
				<SwatchSection title='Chart palette' colors={paletteColors} value={value} onPick={pick} />
				<SwatchSection title='Basic colors' colors={basicColors} value={value} onPick={pick} />
				<CustomColorField value={value} onChange={onChange} />
			</PopoverContent>
		</Popover>
	);
}

function SwatchSection({
	title,
	colors,
	value,
	onPick,
}: {
	title: string;
	colors: string[];
	value: string;
	onPick: (color: string) => void;
}) {
	if (colors.length === 0) {
		return null;
	}
	return (
		<div role='group' aria-label={title} className='flex flex-col gap-1.5'>
			<span className='text-xs font-medium text-muted-foreground'>{title}</span>
			<div className='grid grid-cols-7 gap-1.5'>
				{colors.map((color) => (
					<Swatch
						key={color}
						color={color}
						isSelected={color === value.toLowerCase()}
						onClick={() => onPick(color)}
					/>
				))}
			</div>
		</div>
	);
}

function Swatch({ color, isSelected, onClick }: { color: string; isSelected: boolean; onClick: () => void }) {
	return (
		<button
			type='button'
			aria-label={color}
			aria-pressed={isSelected}
			title={color}
			onClick={onClick}
			className={cn(
				'flex aspect-square cursor-pointer items-center justify-center rounded-md border border-black/10 transition-transform hover:scale-110 focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none dark:border-white/15',
				isSelected && 'ring-2 ring-foreground ring-offset-1 ring-offset-popover',
			)}
			style={{ backgroundColor: color }}
		>
			{isSelected && <Check className='size-3.5' strokeWidth={3} style={{ color: readableInkFor(color) }} />}
		</button>
	);
}

function CustomColorField({ value, onChange }: { value: string; onChange: (color: string) => void }) {
	const [draft, setDraft] = useState(value);

	useEffect(() => {
		setDraft(value);
	}, [value]);

	const commit = (raw: string) => {
		setDraft(raw);
		const color = toHexColor(raw);
		if (color) {
			onChange(color);
		}
	};

	return (
		<div className='flex flex-col gap-1.5 border-t pt-3'>
			<span className='text-xs font-medium text-muted-foreground'>Custom</span>
			<div className='flex items-center gap-2'>
				<input
					type='color'
					aria-label='Custom color'
					value={value}
					onChange={(event) => onChange(event.target.value)}
					className='size-8 shrink-0 cursor-pointer overflow-hidden rounded-md border-none bg-transparent p-0 [&::-moz-color-swatch]:rounded-md [&::-moz-color-swatch]:border-none [&::-webkit-color-swatch-wrapper]:p-0 [&::-webkit-color-swatch]:rounded-md [&::-webkit-color-swatch]:border-none'
				/>
				<Input
					value={draft}
					onChange={(event) => commit(event.target.value)}
					onBlur={() => setDraft(value)}
					aria-label='Hex color'
					spellCheck={false}
					className='h-8 font-mono text-sm'
				/>
			</div>
		</div>
	);
}

function uniqueColors(colors: string[], exclude: string[] = []): string[] {
	const seen = new Set(exclude);
	const unique: string[] = [];
	for (const color of colors) {
		const normalized = color.toLowerCase();
		if (HEX_COLOR.test(normalized) && !seen.has(normalized)) {
			seen.add(normalized);
			unique.push(normalized);
		}
	}
	return unique;
}

function toHexColor(raw: string): string | null {
	const trimmed = raw.trim();
	const color = (trimmed.startsWith('#') ? trimmed : `#${trimmed}`).toLowerCase();
	return HEX_COLOR.test(color) ? color : null;
}
