import type { LucideIcon } from 'lucide-react';
import type { ReactNode } from 'react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';

type CalloutTone = 'warning' | 'error';

const TONE_CLASSES: Record<CalloutTone, { box: string; icon: string }> = {
	warning: { box: 'border-amber-500/30 bg-amber-500/5', icon: 'text-amber-600 dark:text-amber-500' },
	error: { box: 'border-destructive/30 bg-destructive/5', icon: 'text-destructive' },
};

/** What needs a look on a monitoring tab, with an optional shortcut that filters the table down to it. */
export function MonitoringCallout({
	tone,
	icon: Icon,
	title,
	detail,
	onShow,
}: {
	tone: CalloutTone;
	icon: LucideIcon;
	title: ReactNode;
	detail: ReactNode;
	onShow?: () => void;
}) {
	const classes = TONE_CLASSES[tone];
	return (
		<div className={cn('flex items-center gap-3 rounded-xl border px-4 py-3 text-sm', classes.box)}>
			<Icon className={cn('size-4 shrink-0', classes.icon)} />
			<span className='min-w-0 flex-1 break-words'>
				<span className='font-medium'>{title}</span>
				<span className='text-muted-foreground'> · {detail}</span>
			</span>
			{onShow && (
				<Button variant='outline' size='sm' onClick={onShow}>
					Show them
				</Button>
			)}
		</div>
	);
}
