import type { SqlQueryTagConfig } from '@nao/shared/sql-query-tag';
import type { LlmSelectedModel, SemanticLayerMode } from '@nao/shared/types';

import type { DecisionModel } from './decision';

export type WebSearchMode = 'provider';

export interface AgentSettings {
	memoryEnabled?: boolean;
	mapEnabled?: boolean;
	/** Lets boards render and lists the board files of the project with its stories. Off unless an admin turns it on. */
	dbtChartsEnabled?: boolean;
	requireConversationFeedback?: boolean;
	readableSources?: string[];
	experimental?: {
		codemode?: boolean;
		sandboxes?: boolean;
	};
	transcribe?: {
		enabled?: boolean;
		provider?: string;
		modelId?: string;
	};
	sql?: {
		dangerouslyWritePermEnabled?: boolean;
		enforceExcludedColumns?: boolean;
		/** Ignored when nao_config.yaml declares a `query_tag`, which wins over the admin settings. */
		queryTag?: SqlQueryTagConfig & { enabled: boolean };
	};
	webSearch?: {
		enabled?: boolean;
		mode?: WebSearchMode;
	};
	semanticLayer?: {
		mode?: SemanticLayerMode;
	};
	/** Model decisions run on; absent means the first model of a connected provider. */
	decision?: DecisionModel;
	/** Lets the decision model answer chat messages that only restyle a story chart, without an agent run. */
	decisionQuickEdits?: boolean;
	subagent?: {
		/** Model subagents run on; null or absent means the model of the chat that spawned them. */
		model?: LlmSelectedModel | null;
	};
	conversationCost?: {
		/** Dollars from which a chat warns its user, then again at each of `CONVERSATION_COST_TIER_FACTORS`; absent or null is off. */
		warningUsd?: number | null;
	};
}
