import type { ToolCallDensity } from '@nao/shared/types';
import { cn } from '@/lib/utils';

const DENSITY_DESCRIPTIONS: Record<ToolCallDensity, string> = {
	hidden: 'The work shrinks to one line that cannot be opened. Answers, visuals and follow-ups stay.',
	focused: 'All the work folds into a single line you can expand.',
	compact: 'Tool calls group into collapsed lines between the notes.',
	detailed: 'Queries and code open as full cards.',
};

const CHART_BAR_HEIGHTS = ['h-2', 'h-4', 'h-3', 'h-5', 'h-3.5', 'h-4.5'];

export function ToolCallDensityPreview({ density }: { density: ToolCallDensity }) {
	return (
		<div className='flex w-48 flex-col gap-2'>
			<div className='flex flex-col gap-2 rounded-md border bg-background p-2.5'>
				<SkeletonLine className='ml-auto w-16 bg-muted-foreground/40' />
				<WorkPreview density={density} />
				<AnswerPreview />
			</div>
			<p className='text-muted-foreground'>{DENSITY_DESCRIPTIONS[density]}</p>
		</div>
	);
}

function WorkPreview({ density }: { density: ToolCallDensity }) {
	switch (density) {
		case 'hidden':
			return <SkeletonLine className='w-14' />;
		case 'focused':
			return <ToolCallLine className='w-20' />;
		case 'compact':
			return (
				<div className='flex flex-col gap-1.5'>
					<ToolCallLine className='w-24' />
					<SkeletonLine className='w-28' />
					<ToolCallLine className='w-16' />
				</div>
			);
		case 'detailed':
			return (
				<div className='flex flex-col gap-1.5'>
					<ToolCallLine className='w-24' />
					<QueryCard />
					<ToolCallLine className='w-16' />
				</div>
			);
	}
}

function ToolCallLine({ className }: { className: string }) {
	return (
		<div className='flex items-center gap-1.5'>
			<span className='size-1.5 rounded-full bg-primary/70' />
			<SkeletonLine className={className} />
		</div>
	);
}

function QueryCard() {
	return (
		<div className='flex flex-col gap-1 rounded border bg-muted/60 p-1.5'>
			<SkeletonLine className='w-20 bg-primary/40' />
			<SkeletonLine className='w-28' />
			<SkeletonLine className='w-14' />
		</div>
	);
}

function AnswerPreview() {
	return (
		<div className='flex flex-col gap-1.5'>
			<SkeletonLine className='w-full' />
			<SkeletonLine className='w-3/4' />
			<div className='flex h-8 items-end gap-1 rounded border px-1.5 pb-1'>
				{CHART_BAR_HEIGHTS.map((height, index) => (
					<span key={index} className={cn('w-2 rounded-sm bg-brand-gradient', height)} />
				))}
			</div>
		</div>
	);
}

function SkeletonLine({ className }: { className: string }) {
	return <span className={cn('block h-1.5 rounded-full bg-muted-foreground/25', className)} />;
}
