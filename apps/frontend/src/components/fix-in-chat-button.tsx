import { MessageSquare } from 'lucide-react';

import { useOptionalAgentContext } from '@/contexts/agent.provider';
import { Button } from '@/components/ui/button';
import { requestAskMessage, useHasEditableAskBar } from '@/stores/ask-bar';

export function FixInChatButton({ message, className }: { message: string; className?: string }) {
	const agent = useOptionalAgentContext();
	const hasEditableAskBar = useHasEditableAskBar();
	const send =
		agent && !agent.isReadonly
			? () => void agent.queueOrSendMessage({ text: message })
			: hasEditableAskBar
				? () => requestAskMessage(message)
				: null;
	if (!send || !message.trim()) {
		return null;
	}

	return (
		<Button type='button' variant='outline' size='sm' className={className} onClick={send}>
			<MessageSquare className='size-3.5' />
			Fix in chat
		</Button>
	);
}
