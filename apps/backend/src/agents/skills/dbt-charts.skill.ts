import { story } from '@nao/shared/tools';

import { readBoardGuide } from '../../services/dbt-charts.service';
import type { InternalSkill } from './types';

const PAGE_PREFIX = 'dbt-charts-';

const NAO_BOARD_RULES = `# dbt Charts in nao

A dbt Charts board is a dashboard written in YAML. In nao it lives in a fenced code block whose language is \`${story.BOARD_LANGUAGE}\`, inside the markdown of a classic story (or of a chat answer, for a one-off look), and renders there as a live board:

\`\`\`${story.BOARD_LANGUAGE}
title: Orders
queries:
  by_month: SELECT month, revenue FROM orders ORDER BY month
charts:
  trend: { type: line, query: by_month, x: month, y: revenue }
rows: [trend]
\`\`\`

The guide below is written by dbt Labs for their own tools. In nao:

- \`source:\` is the name of a nao database, the one execute_sql takes as database_id. Omit it when the project has a single database. Data files, \`sources:\` entries, \`dbt_charts.yml\` and \`setup_sql\` are not available.
- Queries are read-only and run as the person looking at the board, with their own data access.
- \`ref()\` and \`source()\` resolve when the project holds a dbt project with a compiled manifest.
- \`execute_sql(source=…)\` is nao's execute_sql, where the source goes in database_id: explore tables and test each query with it first.
- \`render_board\` is the story tool: creating or updating the story returns one \`board_reports\` entry per board, with what it draws and its errors. Fix every error before you finish.
- \`get_skill('<page>')\` is load_skill with \`${PAGE_PREFIX}<page>\`.
- A board stands alone: it cannot read a nao query_id, and nao <chart> tags cannot read its queries.
`;

const TURNED_OFF =
	'A dbt Charts board would not render here: dbt Charts is turned off in this project, or raw SQL on the warehouse is disabled. Use nao charts instead, and tell the user an admin can turn dbt Charts on in the agent settings.';

export const dbtChartsSkill: InternalSkill = {
	name: 'dbt-charts',
	description:
		'How to write a dbt Charts board: a dashboard in YAML (queries, charts, filters, layout) that renders live inside a story or a chat answer. Load this when the user asks for dbt Charts, a dbt Charts board or a dashboard as code.',
	body: async ({ canDrawBoards }) => {
		return canDrawBoards ? `${NAO_BOARD_RULES}\n${await readBoardGuide('chart')}` : TURNED_OFF;
	},
};

/** The other pages of the dbt Charts guide: loadable by name, never listed in the system prompt. */
export const findDbtChartsPage = (name: string): InternalSkill | undefined => {
	if (!name.startsWith(PAGE_PREFIX)) {
		return undefined;
	}
	const page = name.slice(PAGE_PREFIX.length);
	return { name, description: '', body: ({ canDrawBoards }) => (canDrawBoards ? readBoardGuide(page) : TURNED_OFF) };
};
