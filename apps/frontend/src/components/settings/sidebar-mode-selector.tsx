import { ListChecks, MessagesSquare } from 'lucide-react';
import { Button } from '../ui/button';
import type { SidebarMode } from '@nao/shared/types';
import { useSidebarMode } from '@/hooks/use-sidebar-mode';
import { cn } from '@/lib/utils';

const SIDEBAR_MODE_OPTIONS: { value: SidebarMode; label: string; icon: typeof ListChecks }[] = [
	{ value: 'classic', label: 'Classic', icon: MessagesSquare },
	{ value: 'tasks', label: 'Tasks', icon: ListChecks },
];

export const SidebarModeSelector = () => {
	const [sidebarMode, setSidebarMode] = useSidebarMode();

	return (
		<div className='flex gap-1'>
			{SIDEBAR_MODE_OPTIONS.map((option) => {
				const Icon = option.icon;
				const isSelected = sidebarMode === option.value;
				return (
					<Button
						key={option.value}
						onClick={() => setSidebarMode(option.value)}
						variant={isSelected ? 'ghost' : 'ghost-muted'}
						size='sm'
						className={cn(
							'rounded-full px-2.5',
							isSelected
								? 'bg-accent text-foreground'
								: 'text-muted-foreground hover:bg-accent/60 hover:text-foreground',
						)}
					>
						<Icon className='size-3.5' />
						{option.label}
					</Button>
				);
			})}
		</div>
	);
};
