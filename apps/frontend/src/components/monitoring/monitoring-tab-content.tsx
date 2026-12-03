import type { ReactNode } from 'react';

export function MonitoringTabContent({ children }: { children: ReactNode }) {
	return (
		<div className='flex-1 overflow-auto [scrollbar-gutter:stable]'>
			<div className='mx-auto flex w-full max-w-7xl flex-col gap-3 px-4 py-4 md:px-8 md:py-6'>{children}</div>
		</div>
	);
}
