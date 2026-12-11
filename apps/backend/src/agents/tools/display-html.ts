import { STORY_APP_MANIFEST_PATH } from '@nao/shared/story-app';
import { displayHtml } from '@nao/shared/tools';

import { DisplayHtmlOutput, renderToModelOutput } from '../../components/tool-outputs';
import { getQueryResult } from '../../services/query-result.service';
import { buildStoryApp, type StorySourceFile } from '../../services/story-app-build';
import type { ToolContext } from '../../types/tools';
import { extractCustomStoryQueryIds } from '../../utils/story-query-data';
import { createTool } from '../../utils/tools';

/** Every open chat may hold several assets, so each stays far below the 2 MB a story may weigh. */
const MAX_ASSET_BYTES = 256 * 1024;
const VIEWPORT_HEIGHT_PATTERN = /\b100d?vh\b/;
/** Kit layouts imported under any name, or used through a namespace import. */
const FULL_PAGE_LAYOUT_PATTERN =
	/import\s*\{[^}]*\b(Slides|Canvas)\b[^}]*\}\s*from\s*['"]@nao\/story-kit['"]|<(\w+\.)?(Slides|Canvas)\b/;

export default createTool<displayHtml.Input, displayHtml.Output>({
	description: [
		'Display an HTML asset inline in the conversation: a composed visual that one display_chart cannot draw, such as a KPI scorecard, a comparison, a funnel, a diagram, a small calculator or a mix of charts and text.',
		'Prefer display_chart for a single chart or table, and the story tool when the user asks for a story, a dashboard or a report to keep.',
		'It runs like an HTML or React custom story, sandboxed and themed with the brand of the project: style it only with the theme variables (var(--foreground), var(--muted-foreground), var(--card), var(--border), var(--primary), var(--chart-1…11), var(--font-sans), var(--font-heading), var(--radius)), never with colours or fonts of your own, so it matches the chat in light and dark mode.',
		'Read rows with `await nao.query("query_id")` → { columns, data } in HTML, or with @nao/story-kit blocks (<KpiCard>, <BarChart>, <Chart>, <DataTable>…) in React, which draw the same charts as display_chart; never paste rows into the code.',
		'Load the custom-story-kit skill before your first asset: it lists the blocks and their props, the theme variables, the nao-chip/nao-button classes and the nao HTML API. Its files, nao.json and publishing do not apply here: an asset is one file.',
		'The asset sizes to its content and the width of the chat: no 100vh, no fixed page width, use flex or grid with wrapping. It cannot reach the network, run SQL, call models or keep state.',
	].join(' '),
	inputSchema: displayHtml.InputSchema,
	outputSchema: displayHtml.OutputSchema,

	execute: async (input, context) => {
		const error = await findAssetError(input, context);
		if (error) {
			return fail(error);
		}

		const build = await buildStoryApp(assetFiles(input));
		if (!build.ok) {
			return fail(`The asset did not build:\n${build.errors.join('\n')}`);
		}

		const size =
			Buffer.byteLength(build.app.bundle) +
			Buffer.byteLength(build.app.kind === 'html' ? build.app.pageShell : '');
		if (size > MAX_ASSET_BYTES) {
			return fail(
				`The asset weighs ${Math.round(size / 1024)}KB, over the ${MAX_ASSET_BYTES / 1024}KB an inline asset may weigh. Read the rows with queries instead of writing them in the code, or build a story.`,
			);
		}
		return { _version: '1', success: true, app: build.app };
	},

	toModelOutput: ({ output }) => renderToModelOutput(DisplayHtmlOutput({ output }), output),
});

async function findAssetError(input: displayHtml.Input, context: ToolContext): Promise<string | null> {
	if (!context.supportsCustomCharts) {
		return 'HTML assets are only available in interactive web chats.';
	}
	if (VIEWPORT_HEIGHT_PATTERN.test(input.code)) {
		return 'The asset uses 100vh, but an inline asset grows with its content: remove the viewport heights.';
	}
	if (FULL_PAGE_LAYOUT_PATTERN.test(input.code)) {
		return 'Slides and Canvas fill a whole page: lay out an inline asset with flex or grid instead.';
	}
	const missingQueryIds = await findMissingQueryIds(input.code, context);
	if (missingQueryIds.length > 0) {
		return `No query result in this chat for ${missingQueryIds.join(', ')}. Run execute_sql first and use its query id.`;
	}
	return null;
}

async function findMissingQueryIds(code: string, context: ToolContext): Promise<string[]> {
	const queryIds = [...extractCustomStoryQueryIds([{ content: code }])];
	const results = await Promise.all(queryIds.map((queryId) => getQueryResult(context, queryId)));
	return queryIds.filter((_queryId, index) => !results[index]);
}

function assetFiles({ format, code }: displayHtml.Input): StorySourceFile[] {
	if (format === 'react') {
		return [{ path: 'app.jsx', content: code }];
	}
	return [
		{ path: 'index.html', content: code },
		{ path: STORY_APP_MANIFEST_PATH, content: JSON.stringify({ entry: 'index.html' }) },
	];
}

function fail(error: string): displayHtml.Output {
	return { _version: '1', success: false, error };
}
