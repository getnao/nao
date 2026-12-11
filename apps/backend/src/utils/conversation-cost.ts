import { CONVERSATION_COST_TIER_FACTORS, type ConversationCostTier } from '@nao/shared/types';

import * as usageQueries from '../queries/usage.queries';
import type { ConversationCost } from '../types/chat';
import { logger } from './logger';

const HIDDEN_CONVERSATION_COST: ConversationCost = { costUsd: null, tier: 0 };

/**
 * Users see the cost only once the chat reaches the warning threshold; admins replaying a chat always do.
 * Hidden when it cannot be computed, so the rest of the context usage still loads.
 */
export async function safeGetConversationCost(opts: {
	projectId: string;
	chatId: string;
	warningUsd: number | null | undefined;
	showWithoutWarning?: boolean;
}): Promise<ConversationCost> {
	const warningUsd = opts.warningUsd ?? null;
	if (!warningUsd && !opts.showWithoutWarning) {
		return HIDDEN_CONVERSATION_COST;
	}
	try {
		const costUsd = await usageQueries.getChatCost(opts.projectId, opts.chatId);
		const tier = resolveConversationCostTier(costUsd, warningUsd);
		if (tier === 0 && !opts.showWithoutWarning) {
			return HIDDEN_CONVERSATION_COST;
		}
		return { costUsd, tier };
	} catch (error) {
		logger.error(`Failed to compute conversation cost: ${String(error)}`, {
			source: 'agent',
			projectId: opts.projectId,
			context: { chatId: opts.chatId },
		});
		return HIDDEN_CONVERSATION_COST;
	}
}

/** How many multiples of the warning threshold the conversation has crossed: 0 below it or when either is unknown. */
export function resolveConversationCostTier(costUsd: number | null, warningUsd: number | null): ConversationCostTier {
	if (costUsd === null || !warningUsd) {
		return 0;
	}
	return CONVERSATION_COST_TIER_FACTORS.filter((factor) => costUsd >= warningUsd * factor)
		.length as ConversationCostTier;
}
