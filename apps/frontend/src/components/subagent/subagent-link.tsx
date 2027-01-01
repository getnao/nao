import { Link } from '@tanstack/react-router';
import type { ReactNode } from 'react';

import { useSidePanel } from '@/contexts/side-panel';
import { keepInboxOrigin } from '@/hooks/use-inbox-origin';

interface SubagentLinkProps {
	chatId: string;
	toolCallId: string;
	className?: string;
	children: ReactNode;
}

/** Opens a subagent run as its own conversation, staying inside the admin replay when the chat is replayed. */
export function SubagentLink({ chatId, toolCallId, className, children }: SubagentLinkProps) {
	const { isReplay } = useSidePanel();

	if (isReplay) {
		return (
			<Link
				from='/settings/usage/replay/$chatId'
				to='/settings/usage/replay/$chatId/subagent/$toolCallId'
				params={{ chatId, toolCallId }}
				search={true}
				state={keepInboxOrigin}
				className={className}
			>
				{children}
			</Link>
		);
	}

	return (
		<Link to='/$chatId/subagent/$toolCallId' params={{ chatId, toolCallId }} className={className}>
			{children}
		</Link>
	);
}
