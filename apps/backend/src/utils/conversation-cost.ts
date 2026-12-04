import { CONVERSATION_COST_TIER_FACTORS, type ConversationCostTier } from '@nao/shared/types';

import * as usageQueries from '../queries/usage.queries';
import type { ConversationCost } from '../types/chat';

const HIDDEN_CONVERSATION_COST: ConversationCost = { costUsd: null, tier: 0 };

/** Users see the cost only once an admin sets a warning threshold; admins replaying a chat always do. */
export async function getConversationCost(opts: {
	projectId: string;
	chatId: string;
	warningUsd: number | null | undefined;
	showWithoutWarning?: boolean;
}): Promise<ConversationCost> {
	const warningUsd = opts.warningUsd ?? null;
	if (!warningUsd && !opts.showWithoutWarning) {
		return HIDDEN_CONVERSATION_COST;
	}
	const costUsd = await usageQueries.getChatCost(opts.projectId, opts.chatId);
	return { costUsd, tier: resolveConversationCostTier(costUsd, warningUsd) };
}

/** How many multiples of the warning threshold the conversation has crossed: 0 below it or when either is unknown. */
export function resolveConversationCostTier(costUsd: number | null, warningUsd: number | null): ConversationCostTier {
	if (costUsd === null || !warningUsd) {
		return 0;
	}
	return CONVERSATION_COST_TIER_FACTORS.filter((factor) => costUsd >= warningUsd * factor)
		.length as ConversationCostTier;
}
