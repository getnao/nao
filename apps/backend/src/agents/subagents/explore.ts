import { ExploreSubagentPrompt } from '../../components/ai';
import { renderToMarkdown } from '../../lib/markdown';
import { readProjectContext } from '../../utils/nao-config';
import { truncateMiddle } from '../../utils/utils';
import grep from '../tools/grep';
import list from '../tools/list';
import read from '../tools/read';
import search from '../tools/search';
import { getUserRules } from '../user-rules';
import type { SubagentDefinition } from './types';

const USER_RULES_MAX_CHARS = 6_000;
const EXPLORE_MAX_STEPS = 15;

export const exploreSubagent: SubagentDefinition = {
	type: 'explore',
	description: [
		'Explores the project context to find what a question needs (tables, columns, joins, metric definitions, docs, rules) and reports it with file paths.',
		'Use it when the relevant context is not yet known in the conversation and finding it would take more than a couple of lookups.',
		'The prompt must state the thoroughness level: "quick" for a targeted lookup, "medium" for a moderate exploration, "very thorough" for a comprehensive sweep across locations and naming conventions.',
	].join(' '),
	maxSteps: EXPLORE_MAX_STEPS,
	tools: { read, list, grep, search },
	systemPrompt: (context) => {
		const { repos, templates, presence } = readProjectContext(context.projectFolder);
		const userRules = getUserRules(context.projectFolder, context.userRulesGroupAccess);
		return renderToMarkdown(
			ExploreSubagentPrompt({
				maxSteps: EXPLORE_MAX_STEPS,
				templates,
				repoNames: repos.map((repo) => repo.name),
				contextPresence: presence,
				userRules: userRules ? truncateMiddle(userRules, USER_RULES_MAX_CHARS) : undefined,
				isUserRulesExcerpt: (userRules?.length ?? 0) > USER_RULES_MAX_CHARS,
			}),
		);
	},
};
