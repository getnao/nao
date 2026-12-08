import { Slider } from 'radix-ui';
import { TOOL_CALL_DENSITIES, TOOL_CALL_DENSITY_LABELS } from '@nao/shared/types';
import type { ToolCallDensity } from '@nao/shared/types';
import { cn } from '@/lib/utils';
import { useLocale } from '@/contexts/locale.provider';

const THUMB_SIZE_PX = 16;

const densityOptions = TOOL_CALL_DENSITIES.map((value) => ({ value, label: TOOL_CALL_DENSITY_LABELS[value] }));

export const ToolCallDensitySlider = ({
	value,
	onValueChange,
	disabled = false,
}: {
	value: ToolCallDensity;
	onValueChange: (value: ToolCallDensity) => void;
	disabled?: boolean;
}) => {
	const { t } = useLocale();
	const selectedIndex = densityOptions.findIndex((option) => option.value === value);

	return (
		<div className='flex w-64 flex-col gap-1.5'>
			<Slider.Root
				className={cn(
					'relative flex h-4 w-full touch-none select-none items-center transition-opacity',
					disabled && 'cursor-default opacity-50',
				)}
				value={[selectedIndex]}
				onValueChange={([index]) => onValueChange(densityOptions[index].value)}
				min={0}
				max={densityOptions.length - 1}
				step={1}
				disabled={disabled}
			>
				<Slider.Track className='relative h-1.5 grow rounded-full bg-muted-foreground/25'>
					{densityOptions.map((option, index) => (
						<span
							key={option.value}
							className={cn(
								'absolute top-1/2 size-1 -translate-x-1/2 -translate-y-1/2 rounded-full bg-muted-foreground/60',
								index === selectedIndex && 'opacity-0',
							)}
							style={{ left: getStepDotLeft(index) }}
						/>
					))}
				</Slider.Track>
				<Slider.Thumb
					aria-label={t('Tool call density')}
					className={cn(
						'block size-4 rounded-full border border-transparent bg-brand-gradient shadow-md transition-colors',
						disabled ? 'cursor-default' : 'cursor-pointer',
						'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
					)}
				/>
			</Slider.Root>
			<div className='flex justify-between text-xs'>
				{densityOptions.map((option) => (
					<button
						key={option.value}
						type='button'
						onClick={() => onValueChange(option.value)}
						disabled={disabled}
						className={cn(
							'transition-colors',
							disabled ? 'cursor-default opacity-60' : 'cursor-pointer hover:text-foreground',
							option.value === value ? 'font-medium text-foreground' : 'text-muted-foreground',
						)}
					>
						{t(option.label)}
					</button>
				))}
			</div>
		</div>
	);
};

/** Radix keeps the thumb inside the track, so its center sits half a thumb in at the ends and drifts linearly between. */
function getStepDotLeft(index: number): string {
	const percent = (index / (densityOptions.length - 1)) * 100;
	const offsetPx = THUMB_SIZE_PX / 2 - (percent / 100) * THUMB_SIZE_PX;
	return `calc(${percent}% + ${offsetPx}px)`;
}
