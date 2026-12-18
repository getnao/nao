import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertTriangle, MessageSquarePlus, X } from 'lucide-react';
import type { ConversationCostTier } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { useChatContextUsage } from '@/hooks/use-chat-context-usage';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { createLocalStorage } from '@/lib/local-storage';
import { formatUsd } from '@/lib/monitoring-format';

const COST_TOOLTIP = 'Each message re-sends the whole chat. Start a new chat or use a live story.';

/** Shown above the chat input when the overview panel is not docked beside the conversation. */
export function ConversationCostWarning({ onNewConversation }: { onNewConversation?: () => void }) {
	const { chatId, contextUsage } = useChatContextUsage();

	if (!chatId || !contextUsage || contextUsage.cost.tier === 0 || contextUsage.cost.costUsd === null) {
		return null;
	}

	return (
		<ConversationCostWarningBanner
			key={chatId}
			chatId={chatId}
			tier={contextUsage.cost.tier}
			costUsd={contextUsage.cost.costUsd}
			onNewConversation={onNewConversation}
		/>
	);
}

/** Compact row shown inside the docked overview panel in place of the banner above the chat input. */
export function ConversationCostPanelWarning() {
	const { contextUsage } = useChatContextUsage();
	const navigate = useNavigate();

	if (!contextUsage || contextUsage.cost.tier === 0 || contextUsage.cost.costUsd === null) {
		return null;
	}

	const costLabel = formatUsd(contextUsage.cost.costUsd);

	return (
		<div role='status' className='flex items-center gap-1.5 px-2 py-1'>
			<span className='text-[11px] font-medium uppercase tracking-wide text-muted-foreground'>Chat cost</span>
			<Tooltip delayDuration={200}>
				<TooltipTrigger asChild>
					<span
						tabIndex={0}
						aria-label={`Chat cost ${costLabel}. ${COST_TOOLTIP}`}
						className='ml-auto cursor-default rounded-sm text-[11px] font-medium text-amber-600 outline-none focus-visible:ring-2 focus-visible:ring-ring/50 dark:text-amber-500 tabular-nums'
					>
						{costLabel}
					</span>
				</TooltipTrigger>
				<TooltipContent side='top' align='end'>
					{COST_TOOLTIP}
				</TooltipContent>
			</Tooltip>
			<Tooltip delayDuration={200}>
				<TooltipTrigger asChild>
					<button
						type='button'
						aria-label='New chat'
						onClick={() => navigate({ to: '/' })}
						className='-mr-1 flex size-5 cursor-pointer items-center justify-center rounded text-muted-foreground hover:bg-accent hover:text-foreground'
					>
						<MessageSquarePlus className='size-3.5' />
					</button>
				</TooltipTrigger>
				<TooltipContent side='top' align='end'>
					New chat
				</TooltipContent>
			</Tooltip>
		</div>
	);
}

function ConversationCostWarningBanner({
	chatId,
	tier,
	costUsd,
	onNewConversation,
}: {
	chatId: string;
	tier: ConversationCostTier;
	costUsd: number;
	onNewConversation?: () => void;
}) {
	const navigate = useNavigate();
	const storage = useMemo(() => dismissedTierStorage(chatId), [chatId]);
	const [dismissedTier, setDismissedTier] = useLocalStorage(storage);

	if (tier <= dismissedTier) {
		return null;
	}

	const startNewConversation = () => {
		if (onNewConversation) {
			onNewConversation();
			return;
		}
		navigate({ to: '/' });
	};

	return (
		<div
			role='status'
			className='mb-2 flex items-start gap-2.5 rounded-2xl border border-input/50 bg-muted/50 px-3 py-2.5 text-sm text-muted-foreground animate-in fade-in slide-in-from-bottom-2 duration-200'
		>
			<AlertTriangle className='size-4 shrink-0 mt-0.5 text-amber-500' />
			<div className='flex flex-1 min-w-0 flex-col items-start gap-2'>
				<p>
					This conversation has already cost{' '}
					<strong className='font-medium text-foreground'>{formatUsd(costUsd)}</strong>. Each new message
					re-sends the whole conversation, so it keeps getting more expensive. For an analysis you refresh
					regularly, a live story is the better fit. Otherwise, start a new conversation.
				</p>
				<Button variant='outline' size='sm' onClick={startNewConversation}>
					New conversation
				</Button>
			</div>
			<Button
				variant='ghost'
				size='icon-xs'
				aria-label='Dismiss'
				className='shrink-0'
				onClick={() => setDismissedTier(tier)}
			>
				<X />
			</Button>
		</div>
	);
}

function dismissedTierStorage(chatId: string) {
	return createLocalStorage<number>(`nao:conversation-cost-dismissed:${chatId}`, 0);
}
