import { ChevronRight } from 'lucide-react';
import type { ReactNode } from 'react';

export function InboxBreadcrumb({
	onBack,
	onReview,
	children,
}: {
	onBack: () => void;
	onReview?: () => void;
	children?: ReactNode;
}) {
	return (
		<nav aria-label='Inbox navigation' className='flex shrink-0 items-center gap-1 text-base font-medium'>
			<CrumbButton onClick={onBack}>Inbox</CrumbButton>
			<ChevronRight className='size-4 shrink-0 text-muted-foreground/50' />
			{onReview && (
				<>
					<CrumbButton onClick={onReview}>Review</CrumbButton>
					<ChevronRight className='size-4 shrink-0 text-muted-foreground/50' />
				</>
			)}
			{children}
		</nav>
	);
}

function CrumbButton({ onClick, children }: { onClick: () => void; children: string }) {
	return (
		<button
			type='button'
			onClick={onClick}
			className='cursor-pointer text-muted-foreground transition-colors hover:text-foreground'
		>
			{children}
		</button>
	);
}
