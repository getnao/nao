import { Slider } from 'radix-ui';
import { TOOL_CALL_DENSITIES, TOOL_CALL_DENSITY_LABELS } from '@nao/shared/types';
import type { ToolCallDensity } from '@nao/shared/types';
import { ToolCallDensityPreview } from '@/components/settings/tool-call-density-preview';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { cn } from '@/lib/utils';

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
	const selectedIndex = densityOptions.findIndex((option) => option.value === value);

	return (
		<TooltipProvider delayDuration={150}>
			<div className='flex w-72 flex-col gap-1.5 pr-5 pl-7'>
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
								style={{ left: getStepCenterLeft(index) }}
							/>
						))}
					</Slider.Track>
					<Slider.Thumb
						aria-label='Tool call density'
						className={cn(
							'block size-4 rounded-full border border-transparent bg-brand-gradient shadow-md transition-colors',
							disabled ? 'cursor-default' : 'cursor-pointer',
							'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
						)}
					/>
				</Slider.Root>
				<div className='relative h-4 text-xs'>
					{densityOptions.map((option, index) => (
						<Tooltip key={option.value}>
							<TooltipTrigger asChild>
								<button
									type='button'
									onClick={() => onValueChange(option.value)}
									disabled={disabled}
									className={cn(
										'absolute top-0 -translate-x-1/2 whitespace-nowrap transition-colors',
										disabled ? 'cursor-default opacity-60' : 'cursor-pointer hover:text-foreground',
										option.value === value
											? 'font-medium text-foreground'
											: 'text-muted-foreground',
									)}
									style={{ left: getStepCenterLeft(index) }}
								>
									{option.label}
								</button>
							</TooltipTrigger>
							<TooltipContent side='bottom' className='max-w-none p-2.5'>
								<ToolCallDensityPreview density={option.value} />
							</TooltipContent>
						</Tooltip>
					))}
				</div>
			</div>
		</TooltipProvider>
	);
};

/** Radix keeps the thumb inside the track, so its center sits half a thumb in at the ends and drifts linearly between. */
function getStepCenterLeft(index: number): string {
	const percent = (index / (densityOptions.length - 1)) * 100;
	const offsetPx = THUMB_SIZE_PX / 2 - (percent / 100) * THUMB_SIZE_PX;
	return `calc(${percent}% + ${offsetPx}px)`;
}
