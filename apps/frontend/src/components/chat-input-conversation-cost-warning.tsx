import { useMemo } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { AlertTriangle, X } from 'lucide-react';
import type { ConversationCostTier } from '@nao/shared/types';
import { Button } from '@/components/ui/button';
import { useChatContextUsage } from '@/hooks/use-chat-context-usage';
import { useLocalStorage } from '@/hooks/use-local-storage';
import { createLocalStorage } from '@/lib/local-storage';
import { formatUsd } from '@/lib/monitoring-format';

const MIN_CONTEXT_MULTIPLE_SHOWN = 2;

/** Shown by the app, never by the agent, once the conversation's cost crosses a tier the admin set. */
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
			contextMultiple={computeContextMultiple(contextUsage.tokensUsed, contextUsage.baseTokens)}
			onNewConversation={onNewConversation}
		/>
	);
}

function ConversationCostWarningBanner({
	chatId,
	tier,
	costUsd,
	contextMultiple,
	onNewConversation,
}: {
	chatId: string;
	tier: ConversationCostTier;
	costUsd: number;
	contextMultiple: number;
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
					<strong className='font-medium text-foreground'>{formatUsd(costUsd)}</strong>.{' '}
					{describeContextGrowth(contextMultiple)}, so it keeps getting more expensive. For an analysis you
					refresh regularly, a live story is the better fit. Otherwise, start a new conversation.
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

function describeContextGrowth(contextMultiple: number): string {
	return contextMultiple >= MIN_CONTEXT_MULTIPLE_SHOWN
		? `Each new message re-sends about ${contextMultiple}× the context of a fresh conversation`
		: 'Each new message re-sends the whole conversation';
}

function computeContextMultiple(tokensUsed: number, baseTokens: number): number {
	return baseTokens > 0 ? Math.floor(tokensUsed / baseTokens) : 0;
}

function dismissedTierStorage(chatId: string) {
	return createLocalStorage<number>(`nao:conversation-cost-dismissed:${chatId}`, 0);
}
