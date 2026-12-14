import * as SheetPrimitive from '@radix-ui/react-dialog';
import { X } from 'lucide-react';
import type { ComponentProps, ReactNode } from 'react';

import { Button } from '@/components/ui/button';
import { Dialog, DialogContent } from '@/components/ui/dialog';
import { TabBar } from '@/components/ui/tab-bar';

export type MonitoringPanelLayout = 'sheet' | 'dialog';

interface MonitoringPanelProps {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	title: string;
	/** Small label above the title, e.g. "Monitoring" when the title is the asset's name. */
	eyebrow?: string;
	description?: ReactNode;
	headerActions?: ReactNode;
	tabs?: ReactNode;
	/** `dialog` inside a chat, where the side panel already holds the right edge, so Monitoring doesn't stack a second one. */
	layout?: MonitoringPanelLayout;
	children: ReactNode;
}

/** The frame every asset's Monitoring opens in: a title bar, optional tabs, then a scrolling body. */
export function MonitoringPanel({
	open,
	onOpenChange,
	title,
	eyebrow,
	description,
	headerActions,
	tabs,
	layout = 'sheet',
	children,
}: MonitoringPanelProps) {
	return (
		<MonitoringFrame layout={layout} open={open} onOpenChange={onOpenChange}>
			<header className='flex items-start justify-between gap-2 px-6 pt-5'>
				<div className='flex min-w-0 flex-col gap-0.5'>
					{eyebrow && <span className='truncate text-xs text-muted-foreground'>{eyebrow}</span>}
					<SheetPrimitive.Title className='truncate text-lg font-semibold'>{title}</SheetPrimitive.Title>
					<SheetPrimitive.Description className='flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground'>
						{description}
					</SheetPrimitive.Description>
				</div>
				<div className='flex shrink-0 items-center gap-1.5'>
					{headerActions}
					<SheetPrimitive.Close asChild>
						<Button variant='ghost' size='icon-sm' aria-label='Close'>
							<X className='size-4' />
						</Button>
					</SheetPrimitive.Close>
				</div>
			</header>
			{tabs}
			<div className='min-h-0 flex-1 overflow-y-auto px-6 py-4'>{children}</div>
		</MonitoringFrame>
	);
}

export function MonitoringTabBar<Id extends string>(props: Omit<ComponentProps<typeof TabBar<Id>>, 'className'>) {
	return <TabBar {...props} className='mt-3 px-6 shadow-[inset_0_-1px_0_var(--color-border)]' />;
}

function MonitoringFrame({
	layout,
	open,
	onOpenChange,
	children,
}: Pick<MonitoringPanelProps, 'open' | 'onOpenChange' | 'children'> & { layout: MonitoringPanelLayout }) {
	if (layout === 'dialog') {
		return (
			<Dialog open={open} onOpenChange={onOpenChange}>
				<DialogContent
					showCloseButton={false}
					className='flex h-[min(88vh,52rem)] flex-col gap-0 overflow-hidden p-0 sm:max-w-5xl'
				>
					{children}
				</DialogContent>
			</Dialog>
		);
	}
	return (
		<SheetPrimitive.Root open={open} onOpenChange={onOpenChange}>
			<SheetPrimitive.Portal>
				<SheetPrimitive.Overlay className='data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 fixed inset-0 z-50 bg-black/20' />
				<SheetPrimitive.Content className='data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=open]:slide-in-from-right data-[state=closed]:slide-out-to-right fixed inset-y-0 right-0 z-50 flex w-full max-w-[780px] flex-col border-l bg-background shadow-2xl duration-300 outline-none'>
					{children}
				</SheetPrimitive.Content>
			</SheetPrimitive.Portal>
		</SheetPrimitive.Root>
	);
}
