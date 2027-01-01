import { X } from 'lucide-react';

import { useSidePanelActions } from '@/contexts/side-panel';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

interface SidePanelHeaderProps {
	title: string;
	label?: string;
	actions?: React.ReactNode;
}

export function SidePanelHeader({ title, label, actions }: SidePanelHeaderProps) {
	const { close } = useSidePanelActions();

	return (
		<div className='flex shrink-0 items-center gap-2 border-b px-4 py-2'>
			<SidePanelCloseButton onClick={close} />
			<div className='min-w-0 flex-1'>
				{label && <div className='truncate text-xs font-medium text-muted-foreground'>{label}</div>}
				<div className='truncate text-sm font-semibold' title={title}>
					{title}
				</div>
			</div>
			{actions}
		</div>
	);
}

export function SidePanelCloseButton({ onClick, className }: { onClick: () => void; className?: string }) {
	return (
		<Button
			variant='ghost'
			size='icon-sm'
			className={cn('mr-2 hover:rounded-full', className)}
			onClick={onClick}
			aria-label='Close'
		>
			<X className='size-3.5' strokeWidth={2.25} />
		</Button>
	);
}
