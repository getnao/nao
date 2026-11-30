import { analyticsAgent, analyticsToolsExcluding } from './analytics';
import type { AgentProfile } from './types';

/**
 * Tools a test attempt cannot use. Nobody answers a clarifying question or clicks a follow-up,
 * and attempts run many times over, so they must not create stories or write files in the project.
 * Like memories, past chats belong to whoever runs the test, so the outcome would depend on them.
 */
export const TEST_RUN_EXCLUDED_TOOLS = [
	'clarification',
	'suggest_follow_ups',
	'story',
	'write',
	'str_replace',
	'search_past_chats',
	'read_past_chat',
];

/** The analytics agent answering a `nao test` prompt unattended, so test suites measure what users get. */
export const testRunAgent: AgentProfile = {
	...analyticsAgent,
	tools: analyticsToolsExcluding(TEST_RUN_EXCLUDED_TOOLS),
	source: 'test',
	excludesMemories: true,
	usageCategory: 'test',
};
