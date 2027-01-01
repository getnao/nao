import * as React from 'react';
import { CheckIcon } from 'lucide-react';
import { ContextMenu as ContextMenuPrimitive } from 'radix-ui';

import { MENU_ITEM_CLASS, MENU_LABEL_CLASS, MENU_PANEL_CLASS, MENU_SEPARATOR_CLASS } from '@/components/ui/menu-styles';
import { usePortalContainer } from '@/contexts/portal-container';
import { cn } from '@/lib/utils';

function ContextMenu({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Root>) {
	return <ContextMenuPrimitive.Root data-slot='context-menu' {...props} />;
}

function ContextMenuTrigger({ ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Trigger>) {
	return <ContextMenuPrimitive.Trigger data-slot='context-menu-trigger' {...props} />;
}

/**
 * Anchored to the pointer, which the positioning cannot observe, so it is measured every frame: a right-click made
 * while the menu is still open or closing reopens it at the new pointer instead of where it was.
 */
function ContextMenuContent({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Content>) {
	return (
		<ContextMenuPrimitive.Portal container={usePortalContainer()}>
			<ContextMenuPrimitive.Content
				data-slot='context-menu-content'
				updatePositionStrategy='always'
				className={cn(
					MENU_PANEL_CLASS,
					'data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 z-50 max-h-(--radix-context-menu-content-available-height) origin-(--radix-context-menu-content-transform-origin) min-w-36',
					className,
				)}
				{...props}
			/>
		</ContextMenuPrimitive.Portal>
	);
}

function ContextMenuItem({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Item>) {
	return (
		<ContextMenuPrimitive.Item
			data-slot='context-menu-item'
			className={cn(MENU_ITEM_CLASS, className)}
			{...props}
		/>
	);
}

function ContextMenuCheckboxItem({
	className,
	children,
	...props
}: React.ComponentProps<typeof ContextMenuPrimitive.CheckboxItem>) {
	return (
		<ContextMenuPrimitive.CheckboxItem
			data-slot='context-menu-checkbox-item'
			className={cn(MENU_ITEM_CLASS, 'pr-8', className)}
			{...props}
		>
			<span className='pointer-events-none absolute right-2 flex size-3.5 items-center justify-center'>
				<ContextMenuPrimitive.ItemIndicator>
					<CheckIcon className='size-3.5 text-foreground' />
				</ContextMenuPrimitive.ItemIndicator>
			</span>
			{children}
		</ContextMenuPrimitive.CheckboxItem>
	);
}

function ContextMenuLabel({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Label>) {
	return (
		<ContextMenuPrimitive.Label
			data-slot='context-menu-label'
			className={cn(MENU_LABEL_CLASS, className)}
			{...props}
		/>
	);
}

function ContextMenuSeparator({ className, ...props }: React.ComponentProps<typeof ContextMenuPrimitive.Separator>) {
	return (
		<ContextMenuPrimitive.Separator
			data-slot='context-menu-separator'
			className={cn(MENU_SEPARATOR_CLASS, className)}
			{...props}
		/>
	);
}

export {
	ContextMenu,
	ContextMenuCheckboxItem,
	ContextMenuContent,
	ContextMenuItem,
	ContextMenuLabel,
	ContextMenuSeparator,
	ContextMenuTrigger,
};
