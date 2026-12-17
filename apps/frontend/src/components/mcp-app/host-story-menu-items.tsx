import { Archive, Gauge, PenLine } from 'lucide-react';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

/** The menu starts the request once closed, since it holds the focus while open. */
export function HostStoryMenuItems({ startRequest }: { startRequest: (text: string) => void }) {
	return (
		<>
			<DropdownMenuItem onSelect={() => startRequest('Rename this story to ')}>
				<PenLine strokeWidth={2.25} />
				<span>Rename</span>
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => startRequest('Show me the monitoring of this story')}>
				<Gauge strokeWidth={2.25} />
				<span>Monitoring</span>
			</DropdownMenuItem>
			<DropdownMenuItem onSelect={() => startRequest('Archive this story')}>
				<Archive strokeWidth={2.25} />
				<span>Archive</span>
			</DropdownMenuItem>
		</>
	);
}
