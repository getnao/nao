import { Archive, Gauge, PenLine } from 'lucide-react';

import { DropdownMenuItem } from '@/components/ui/dropdown-menu';

/**
 * The story actions that nao's MCP tools can do start a request in the ask bar, for the user to finish and send to the
 * assistant of the conversation, which runs the tool under their approval. The page itself never changes anything.
 * The menu starts it once closed, since it holds the focus while open.
 */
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
