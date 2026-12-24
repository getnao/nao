import { AlertCircleIcon } from 'lucide-react';
import type { Chat } from '@/queries/use-chat-query';
import { useChatQuery } from '@/queries/use-chat-query';
import { cn } from '@/lib/utils';

export function AutomationRunError({ chatId, className }: { chatId?: string; className?: string }) {
	const { data: errorMessage } = useChatQuery({ chatId, select: selectFailedRunErrorMessage });

	if (!errorMessage) {
		return null;
	}

	return (
		<div className={cn('flex items-start gap-2.5 px-4 py-3 text-red-500', className)} role='alert'>
			<AlertCircleIcon className='size-4 shrink-0 mt-0.5' />
			<div className='flex flex-1 min-w-0 flex-col items-start gap-1 text-sm'>
				<span className='font-medium'>Automation run failed</span>
				<p className='max-h-40 w-full overflow-auto text-red-400 leading-relaxed wrap-anywhere'>
					{errorMessage}
				</p>
			</div>
		</div>
	);
}

function selectFailedRunErrorMessage(chat: Chat): string | null {
	return chat.automationRun?.status === 'failed' ? (chat.automationRun.errorMessage ?? null) : null;
}
