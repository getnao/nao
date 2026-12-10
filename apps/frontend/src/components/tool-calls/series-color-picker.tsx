import { HEX_COLOR } from '@nao/shared/story-theme';
import { readableInkFor } from '@nao/shared/story-theme-contrast';
import { formatHex, hsv } from 'culori';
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

const HUE_GRADIENT = 'linear-gradient(to right, #f00 0%, #ff0 17%, #0f0 33%, #0ff 50%, #00f 67%, #f0f 83%, #f00 100%)';

const ARROW_KEY_DELTAS: Record<string, { s: number; v: number }> = {
	ArrowLeft: { s: -1, v: 0 },
	ArrowRight: { s: 1, v: 0 },
	ArrowUp: { s: 0, v: 1 },
	ArrowDown: { s: 0, v: -1 },
};

interface HsvColor {
	h: number;
	s: number;
	v: number;
}

interface SeriesColorPickerProps {
	value: string;
	palette: string[];
	onChange: (color: string) => void;
}

/** Swatch picker for a chart series: the appearance chart palette first, then basic colours and a custom colour picked visually or as a hex. */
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
		<div className='flex flex-col gap-2 border-t pt-3'>
			<span className='text-xs font-medium text-muted-foreground'>Custom</span>
			<VisualColorPicker value={value} onChange={onChange} />
			<div className='flex items-center gap-2'>
				<span
					aria-hidden
					className='size-8 shrink-0 rounded-md border border-black/10 dark:border-white/15'
					style={{ backgroundColor: value }}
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

/** Hue is kept in local state so it survives dragging through greys, where the hex no longer carries it. */
function VisualColorPicker({ value, onChange }: { value: string; onChange: (color: string) => void }) {
	const [color, setColor] = useState(() => toHsvColor(value));

	useEffect(() => {
		setColor((current) => (hsvToHex(current) === value.toLowerCase() ? current : toHsvColor(value, current.h)));
	}, [value]);

	const update = (next: HsvColor) => {
		setColor(next);
		onChange(hsvToHex(next));
	};

	return (
		<>
			<SaturationBrightnessArea color={color} onChange={update} />
			<input
				type='range'
				aria-label='Hue'
				min={0}
				max={360}
				value={Math.round(color.h)}
				onChange={(event) => update({ ...color, h: Number(event.target.value) })}
				className='h-3 w-full cursor-pointer appearance-none rounded-full [&::-moz-range-thumb]:size-4 [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-2 [&::-moz-range-thumb]:border-white [&::-moz-range-thumb]:bg-transparent [&::-moz-range-thumb]:shadow-md [&::-moz-range-track]:bg-transparent [&::-webkit-slider-thumb]:size-4 [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-2 [&::-webkit-slider-thumb]:border-white [&::-webkit-slider-thumb]:shadow-md'
				style={{ background: HUE_GRADIENT }}
			/>
		</>
	);
}

function SaturationBrightnessArea({ color, onChange }: { color: HsvColor; onChange: (color: HsvColor) => void }) {
	const pickAt = (event: React.PointerEvent<HTMLDivElement>) => {
		const rect = event.currentTarget.getBoundingClientRect();
		onChange({
			...color,
			s: clampUnit((event.clientX - rect.left) / (rect.width || 1)),
			v: 1 - clampUnit((event.clientY - rect.top) / (rect.height || 1)),
		});
	};

	const moveWithKeys = (event: React.KeyboardEvent<HTMLDivElement>) => {
		const step = event.shiftKey ? 0.1 : 0.01;
		const delta = ARROW_KEY_DELTAS[event.key];
		if (!delta) {
			return;
		}
		event.preventDefault();
		onChange({ ...color, s: clampUnit(color.s + delta.s * step), v: clampUnit(color.v + delta.v * step) });
	};

	return (
		<div
			role='slider'
			tabIndex={0}
			aria-label='Saturation and brightness'
			aria-valuetext={`Saturation ${Math.round(color.s * 100)}%, brightness ${Math.round(color.v * 100)}%`}
			onPointerDown={(event) => {
				event.currentTarget.setPointerCapture(event.pointerId);
				pickAt(event);
			}}
			onPointerMove={(event) => {
				if (event.currentTarget.hasPointerCapture(event.pointerId)) {
					pickAt(event);
				}
			}}
			onKeyDown={moveWithKeys}
			className='relative h-32 w-full cursor-crosshair touch-none rounded-md focus-visible:ring-2 focus-visible:ring-ring focus-visible:outline-none'
			style={{
				backgroundColor: `hsl(${color.h} 100% 50%)`,
				backgroundImage:
					'linear-gradient(to top, #000, transparent), linear-gradient(to right, #fff, transparent)',
			}}
		>
			<span
				className='pointer-events-none absolute size-4 -translate-x-1/2 -translate-y-1/2 rounded-full border-2 border-white shadow-md'
				style={{ left: `${color.s * 100}%`, top: `${(1 - color.v) * 100}%`, backgroundColor: hsvToHex(color) }}
			/>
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

function toHsvColor(hex: string, fallbackHue = 0): HsvColor {
	const color = hsv(hex);
	return { h: color?.h ?? fallbackHue, s: color?.s ?? 0, v: color?.v ?? 0 };
}

function hsvToHex(color: HsvColor): string {
	return formatHex({ mode: 'hsv', ...color });
}

function clampUnit(value: number): number {
	return Math.min(1, Math.max(0, value));
}
