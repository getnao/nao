import * as React from 'react';
import { cn } from '@/lib/utils';

const trackClassName =
	'relative inline-flex h-5 w-8 shrink-0 items-center rounded-full px-0.5 bg-muted shadow-[inset_0_0_0_1px_rgba(0,0,0,0.06)] dark:shadow-[inset_0_0_0_1px_rgba(255,255,255,0.07)]';

function SwitchThumb({ checked, mixed }: { checked: boolean; mixed?: boolean }) {
	return (
		<>
			<span
				aria-hidden='true'
				className={cn(
					'pointer-events-none absolute inset-0 rounded-full bg-brand-gradient transition-opacity',
					checked ? 'opacity-100' : mixed ? 'opacity-40' : 'opacity-0',
				)}
			/>
			<span
				className={cn(
					'pointer-events-none relative block h-4 w-4 rounded-full bg-background shadow-lg ring-0 transition-transform motion-safe:duration-300 motion-safe:ease-(--ease-spring)',
					checked ? 'translate-x-3' : mixed ? 'translate-x-1.5' : 'translate-x-0',
				)}
			/>
		</>
	);
}

interface SwitchProps {
	checked: boolean;
	mixed?: boolean;
	onCheckedChange?: (checked: boolean) => void;
	disabled?: boolean;
	id?: string;
	className?: string;
	'aria-label'?: string;
	'aria-labelledby'?: string;
}

export function Switch({
	checked,
	mixed,
	onCheckedChange,
	disabled,
	id,
	className,
	'aria-label': ariaLabel,
	'aria-labelledby': ariaLabelledby,
}: SwitchProps) {
	return (
		<button
			id={id}
			type='button'
			role={mixed ? 'checkbox' : 'switch'}
			aria-checked={mixed ? 'mixed' : checked}
			aria-label={ariaLabel}
			aria-labelledby={ariaLabelledby}
			disabled={disabled}
			onClick={() => onCheckedChange?.(!checked)}
			className={cn(
				trackClassName,
				'cursor-pointer',
				'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
				'disabled:cursor-not-allowed disabled:opacity-50',
				className,
			)}
		>
			<SwitchThumb checked={checked} mixed={mixed} />
		</button>
	);
}

export function SwitchIndicator({ checked, className }: { checked: boolean; className?: string }) {
	return (
		<span aria-hidden='true' className={cn(trackClassName, className)}>
			<SwitchThumb checked={checked} />
		</span>
	);
}
