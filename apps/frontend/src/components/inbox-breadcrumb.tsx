import { Link } from '@tanstack/react-router';
import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

const INBOX_LINK_CLASS_NAME = 'cursor-pointer text-muted-foreground transition-colors hover:text-foreground';

export function InboxBreadcrumb({ onBack, children }: { onBack?: () => void; children?: ReactNode }) {
	return (
		<nav aria-label='Inbox navigation' className='flex shrink-0 items-center gap-1 text-base font-medium'>
			{onBack ? (
				<button type='button' onClick={onBack} className={INBOX_LINK_CLASS_NAME}>
					Inbox
				</button>
			) : (
				<Link to='/inbox' className={INBOX_LINK_CLASS_NAME}>
					Inbox
				</Link>
			)}
			<ChevronRight className='size-4 shrink-0 text-muted-foreground/50' />
			{children}
		</nav>
	);
}
