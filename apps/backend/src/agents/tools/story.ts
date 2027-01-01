import { redactSecrets } from '@nao/shared/secret-redaction';
import type { StoryQueryResult } from '@nao/shared/story-app';
import { extractQueryIds, injectTableFormatting } from '@nao/shared/story-segments';
import { pageRender, story } from '@nao/shared/tools';

import { renderToModelOutput, StoryOutput } from '../../components/tool-outputs';
import type { DBStory } from '../../db/abstractSchema';
import { runStepsInTransaction } from '../../db/query-steps';
import { getDisplayChartTableFormatsForChat } from '../../queries/chart-image';
import type { UpsertedMessage } from '../../queries/chat.queries';
import * as storyQueries from '../../queries/story.queries';
import type { StoryFileInput } from '../../queries/story-file.queries';
import * as storyFileQueries from '../../queries/story-file.queries';
import * as storyFolderQueries from '../../queries/story-folder.queries';
import * as storyImageQueries from '../../queries/story-image.queries';
import {
	getLatestCustomStoryVersionByStoryId,
	getStoredCustomStoryQueryDataByStoryId,
} from '../../services/custom-story';
import {
	applyCustomStoryDraftChanges,
	createCustomStoryDraft,
	publishCustomStoryDraft,
} from '../../services/custom-story-authoring';
import { reportStoryBoards } from '../../services/dbt-charts.service';
import { ensureStoryChat, findEditableStory } from '../../services/editable-story';
import { findPageCode } from '../../services/inline-page';
import type { StoryDataSource } from '../../services/live-story';
import { getQueryResult } from '../../services/query-result.service';
import { describeSemanticLayerCached } from '../../services/semantic-layer.service';
import { acquireStoryEditLock, StoryEditLockedError } from '../../services/story-edit-lock.service';
import { checkClassicStoryData, checkCustomStoryRender, getStoryRefreshErrors } from '../../services/story-errors';
import {
	describeBlockedStoryImages,
	describeUnknownStoryAttachments,
	findBlockedMarkdownImageSources,
	findBlockedStoryImageSources,
	findStoryAttachmentsToLink,
} from '../../services/story-image';
import { customStoryAuthoringError, isCustomStoriesEnabled } from '../../services/story-mount';
import { buildStoryChatQueryCopy, saveStoryVersionAdditionsSteps } from '../../services/story-question';
import {
	getSavedStoryTemplateWarnings,
	getStoryTemplateWarnings,
	sqlQueriesFromResults,
} from '../../services/story-template-validation';
import type { QueryResult, ToolContext } from '../../types/tools';
import { normalizeStoryFilePath } from '../../utils/story-file-path';
import { injectDataTableFormats } from '../../utils/story-kit-jsx';
import { generateStorySlug, isValidStorySlug, STORIES_MOUNT } from '../../utils/story-mount';
import { extractCustomStoryQueryIds } from '../../utils/story-query-data';
import { createTool } from '../../utils/tools';

const STORY_FILTER_DESCRIPTION = [
	'Story-level filters are declared via <filter id="..." label="..." type="select|multi_select|text|search|date_range" ... />.',
	'For select/multi_select, hardcode options=\'["a","b"]\' only for universal constants that do not come from database rows.',
	'Use table+column when each option is the direct value of one database column.',
	'For computed labels or any other database-derived values, execute a separate options query that returns exactly one column named value, then set options_query_id to that query_id.',
	'Add allow_custom="true" to let users type a value that is not in the option list.',
	'IDs and exact codes (user id, order id, SKU) MUST use type="text": it renders the exact value, so put AND user_id = {{ filters.user.sql }} inside its matching {% filter user %} ... {% endfilter %} block.',
	'Filter values render as quoted SQL strings, which warehouses such as BigQuery refuse to compare with a numeric or boolean column. When a select, multi_select or text filter targets a numeric or boolean column or semantic dimension, add value_type="number" or value_type="boolean" so its values render unquoted (and are validated), e.g. <filter id="is_open" label="Open" type="select" dimension="pull_request__is_open" options=\'["true","false"]\' value_type="boolean" />.',
	'type="search" renders \'%value%\' — already wrapped in % and escaped — so only compare it with LIKE/ILIKE: AND name ILIKE {{ filters.q.sql }}. Never use = or IN with a search filter and never strip the %; use type="text" for exact matches.',
	'For hierarchies (category > sub-category), add depends_on="<parent_filter_id>" on the child select/multi_select: its options are narrowed by the parent selection, using the parent filter column on the child table.',
	'Semantic-layer charts (execute_semantic_query) ignore {% filter %} SQL blocks: bind the filter to a dimension instead with dimension="customer__region" (no table/column needed). nao adds the matching where constraint to every semantic-layer chart whose metrics support that dimension, and lists its options through the layer (set metric="<metric>" to choose which metric lists them). A date_range filter with dimension="metric_time" sets the query start_time/end_time.',
	'To let readers switch a metric or grain on semantic-layer charts, run execute_semantic_query with placeholders and defaults, e.g. metrics ["{{ params.metric }}"], group_by ["metric_time__{{ params.grain }}"], params {"metric":"revenue","grain":"week"}, then declare <parameter id="metric" label="Metric" type="metric" options=\'[{"value":"revenue","label":"Revenue"},{"value":"unique_sales","label":"Unique sales"}]\' default="revenue" /> (type="value" for anything else, e.g. grains). Result columns are named after the selected values, so use the same placeholders in chart tags: x_axis_key="metric_time__{{ params.grain }}" series=\'[{"data_key":"{{ params.metric }}","label":"{{ params.metric.label }}"}]\'. {{ params.<id> }} and {{ params.<id>.label }} also work in titles and text.',
	'When using table+column and multiple databases are configured, set database_id on the filter so option loading targets the correct database.',
	'Matching SQL must use template blocks that reference the same filter id, e.g. WHERE 1 = 1 {% filter country %} AND country IN ({{ filters.country.sql }}) {% endfilter %}.',
	"For date_range, {{ filters.<id>.sql }} already expands to 'start' AND 'end' — write {% filter period %} AND order_date BETWEEN {{ filters.period.sql }} {% endfilter %}. Never use .start/.end/.value.",
	'Chat and live refresh strip unset filter blocks so the query still runs; active story filter selections re-render and re-execute SQL.',
	'Invalid filter templates are reported as template_warnings in the tool result — fix them before finishing.',
	'When adding filters to existing charts, prefer execute_sql with query_id set to the existing query so chart/table tags keep the same query_id.',
].join(' ');

export function buildStoryToolDescription({
	mapsEnabled = false,
	customStories = isCustomStoriesEnabled(),
	canReplace = true,
}: { mapsEnabled?: boolean; customStories?: boolean; canReplace?: boolean } = {}) {
	return [
		'Create or modify a nao Story — an interactive document combining markdown text and chart visualizations.',
		'Use "create" to initialize a new story, "update" to search-and-replace within it (producing a new version),',
		'or "replace" to overwrite the entire content (producing a new version). Every action but "create" takes the story id, which "create" returns.',
		'For classic stories, change part of an existing story with "update" on just that part rather than "replace".',
		'Charts are embedded via <chart query_id="..." chart_type="..." x_axis_key="..." series=\'[...]\' title="..." /> (add height="200..2000" in px only when the user explicitly asks for a custom height).',
		'For a secondary Y-axis, use chart_type="mixed" and set y_axis:"right" on the series that uses it. Each series data_key must match a query result column.',
		'After a story edit, inspect the returned story code and resolve template_warnings. A saved version alone is not proof of visual rendering; do not claim the rendered change was verified unless you have evidence. If you cannot verify it, tell the user.',
		'For kpi_card charts you may add comparison_mode="percentage|variation|absolute" to show a period-over-period change pill; this requires the query to return at least two time-ordered rows (one per period) for the metric, and kpi_card does not need x_axis_key.',
		'SQL result tables are embedded via <table query_id="..." title="..." />, never as Markdown tables, so readers can see the SQL behind them. Add columns="a, b" to show some result columns in that order and limit="10" to show the first rows. Story tables keep the conditional formatting of the display_chart table with the same query_id, so they can be colored like in the chat.',
		'Images in classic stories are markdown: ![alt](attachment://<id>) shows an image the user attached in this conversation (each one is followed by its link), and ![alt](gs://bucket/path.png), s3:// or https:// shows a file from a readable source of the project, the only images a story can show. Wrap a link holding spaces in <...>.',
		...(mapsEnabled
			? [
					'Maps are embedded via <map query_id="..." map_type="..." title="..." /> with the same column attributes as display_map:',
					'map_type="points" needs latitude_key and longitude_key, "scatter_bubble" also needs size_key,',
					'"choropleth" needs value_key plus region_key with region_boundaries or boundaries_url, or geometry_key,',
					'and "lines" needs origin_latitude_key, origin_longitude_key, destination_latitude_key and destination_longitude_key, or geometry_key (width_key, curved="true" and arrows="true|false" are optional).',
					'E.g. <map query_id="..." map_type="scatter_bubble" latitude_key="lat" longitude_key="lng" size_key="revenue" title="..." />.',
					'A point or lines map without its coordinate columns renders a placeholder instead of the map.',
				]
			: []),
		STORY_FILTER_DESCRIPTION,
		`Use <grid>...</grid> to place 2–4 charts/tables${mapsEnabled ? '/maps' : ''} side by side; its direct <chart>/<table>${mapsEnabled ? '/<map>' : ''} blocks are the columns.`,
		'For unequal columns add widths="w1,w2,..." to the <grid> — one positive integer per column giving its relative width (e.g. widths="2,1" makes the first column twice as wide as the second). The number of values must equal the number of columns; omit widths for equal columns. Choose widths that fit the content, e.g. a wide time-series next to a narrow KPI or pie.',
		'Use consecutive <tab title="...">...</tab> blocks to organize a story into top-level tabs.',
		'Default to a single flowing story. Use tabs only when the user asks for tabs, or when the content splits into clearly distinct sections that are better separated than stacked (e.g. overview vs. detail, one topic/department/metric per tab). Avoid tabs for a short or single-topic story. Always follow the user\'s explicit request (e.g. "a tab per chart" means one chart per tab). When using tabs, the entire story must consist of <tab title="...">...</tab> blocks — no content outside a tab.',
		'A story can also be referred to as a "canva", an "artifact" or a "report".',
		'Users may edit stories directly; when present, the <conversation-artifacts> block of the latest user message holds the current content of every classic story in this conversation, including user edits, and the draft file paths of custom stories (read them before editing). The tool result reflects the version just produced.',
		'Unless explicitly asked for a story, display a chart with the display_chart tool, not with a story.',
		...(customStories ? [customStoryDescription(canReplace)] : []),
	].join(' ');
}

function customStoryDescription(canReplace: boolean): string {
	const editTools = canReplace ? 'str_replace (or write for a new file)' : 'write';
	return [
		`format="custom" creates a React app instead: "create" seeds a @nao/story-kit starter under /${STORIES_MOUNT}/<id>/ (or takes "files"), edit it with ${editTools}, then "publish" builds and snapshots it.`,
		'See the Custom Stories instructions for when to pick it.',
	].join(' ');
}

type ExistingStory = { code: string; version: number; title: string };

const MARKDOWN_TABLE_DIVIDER = /^(?=.*\|)(?=.*-{3})[\s|:-]+$/;

export default createTool<story.Input, story.Output>({
	description: buildStoryToolDescription(),
	inputSchema: story.InputSchema,
	outputSchema: story.OutputSchema,

	execute: async (input, context) => {
		if (input.action === 'create') {
			return createStory(input, context);
		}

		if (!input.id) {
			return fail('', `"id" is required for the "${input.action}" action.`);
		}
		const found = await findEditableStory(context, input.id);
		if ('error' in found) {
			return fail(input.id, found.error);
		}
		if (input.action === 'check') {
			const output = await checkStory(found.story, context);
			return withStoryLocation(output, found.story, context);
		}
		const output = await runStoryAction(input, found.story, context);
		return withStoryLocation(output, found.story, context);
	},

	toModelOutput: ({ output }) => renderToModelOutput(StoryOutput({ output }), output),
});

/** A new story is named after its title, so the agent only ever handles story ids. */
async function createStory(input: story.Input, context: ToolContext): Promise<story.Output> {
	const slug = input.title ? generateStorySlug(input.title) : '';
	if (slug && slug === context.linkedStory?.slug) {
		return fail(slug, `Story "${input.title}" already exists: it is the story this question is about.`);
	}
	if (input.page) {
		return createStoryFromPage(input, input.page, slug, context);
	}
	return input.format === 'custom'
		? createCustomStory(input, slug, context)
		: createClassicStory(input, slug, context);
}

/** An inline page runs the app.jsx of a custom story, so its code is the story's first draft. */
async function createStoryFromPage(
	input: story.Input,
	previewId: string,
	slug: string,
	context: ToolContext,
): Promise<story.Output> {
	const code = await findPageCode(context.chatId, previewId);
	if (code === null) {
		return fail(slug, `No page with preview_id "${previewId}" was shown in this chat.`);
	}
	const files = [{ path: pageRender.PAGE_ENTRY_PATH, content: code }];
	return createCustomStory({ ...input, format: 'custom', files }, slug, context);
}

/** A failed edit leaves a standalone story without a chat. */
async function withStoryLocation(
	output: story.Output,
	existingStory: DBStory,
	context: ToolContext,
): Promise<story.Output> {
	const chatId = existingStory.chatId ?? (await storyQueries.getStoryById(existingStory.id))?.chatId;
	return {
		...output,
		story_id: existingStory.id,
		...(chatId && chatId !== context.chatId && { story_chat_id: chatId }),
	};
}

async function runStoryAction(input: story.Input, existingStory: DBStory, context: ToolContext): Promise<story.Output> {
	const { slug } = existingStory;
	const lockError = await lockStoryForAgent(existingStory, context);
	if (lockError) {
		return fail(slug, lockError);
	}
	if (existingStory.format === 'custom') {
		return runCustomStoryAction(input, existingStory, context);
	}
	if (input.action === 'publish' || input.action === 'delete_files' || input.action === 'revert') {
		return fail(
			slug,
			`"${input.action}" only applies to custom stories; "${existingStory.title}" is a classic story.`,
		);
	}

	const latest = await storyQueries.getLatestVersionByStoryId(existingStory.id);
	if (!latest) {
		return fail(slug, `Story "${existingStory.title}" does not exist. Use "create" first.`);
	}
	return input.action === 'update'
		? updateClassicStory(input, existingStory, latest, context)
		: replaceClassicStory(input, existingStory, latest, context);
}

async function checkStory(existingStory: DBStory, context: ToolContext): Promise<story.Output> {
	const latest = await storyQueries.getLatestVersionByStoryId(existingStory.id);
	if (!latest) {
		return fail(existingStory.slug, `Story "${existingStory.title}" has no published version to check.`);
	}
	const refreshErrors = await getStoryRefreshErrors(existingStory.id);
	if (existingStory.format !== 'custom') {
		const renderErrors = await checkClassicStoryData(existingStory, latest.code);
		return {
			_version: '1',
			success: true,
			id: existingStory.slug,
			version: latest.version,
			code: latest.code,
			title: existingStory.title,
			...(await savedStoryTemplateWarnings(context, existingStory, latest.code)),
			...(renderErrors.length > 0 && { render_errors: renderErrors }),
			...(refreshErrors.length > 0 && { refresh_errors: refreshErrors }),
		};
	}
	try {
		const version = await getLatestCustomStoryVersionByStoryId(existingStory.id);
		const queryData = await getStoredCustomStoryQueryDataByStoryId(existingStory.id, version.queryIds);
		const renderErrors = await checkCustomStoryRender(existingStory.id, queryData);
		const files = await storyFileQueries.listDraftFiles(existingStory.id);
		return {
			...customResult(
				existingStory.slug,
				{ title: existingStory.title, version: latest.version },
				files.map((file) => file.path),
			),
			...(renderErrors.length > 0 && { render_errors: renderErrors }),
			...(refreshErrors.length > 0 && { refresh_errors: refreshErrors }),
		};
	} catch (error) {
		return fail(existingStory.slug, `Could not check story "${existingStory.title}": ${(error as Error).message}`);
	}
}

async function lockStoryForAgent(existingStory: DBStory, context: ToolContext): Promise<string | null> {
	try {
		await acquireStoryEditLock(existingStory.id, { userId: context.userId, chatId: context.chatId });
		return null;
	} catch (error) {
		if (error instanceof StoryEditLockedError) {
			return `${error.message} Tell the user, and do not retry until they ask you to.`;
		}
		throw error;
	}
}

function fail(id: string, error: string, existing?: ExistingStory): story.Output {
	return {
		_version: '1',
		success: false,
		id,
		version: existing?.version ?? 0,
		code: existing?.code ?? '',
		title: existing?.title ?? '',
		error: redactSecrets(error),
	};
}

async function createClassicStory(input: story.Input, slug: string, context: ToolContext): Promise<story.Output> {
	const { chatId, userId, projectId } = context;
	if (!context.userGroupFeatures.includes('storyCreation')) {
		return fail(slug, 'Story creation is unavailable for this user in this project.');
	}
	if (!input.code || !input.title) {
		return fail(slug, '"code" and "title" are required for the "create" action.');
	}
	const { title } = input;
	const existingStory = await storyQueries.getStoryByChatAndSlug(chatId, slug);
	if (existingStory) {
		return fail(slug, alreadyExistsError(existingStory));
	}

	const code = await carryOverTableFormatting(input.code, chatId);
	const images = await classicStoryImages(null, code, context);
	if ('error' in images) {
		return fail(slug, `Story "${title}" was not created. ${images.error}`);
	}
	const version = await runStepsInTransaction(function* () {
		const created = yield* storyQueries.createStoryVersionSteps({
			chatId,
			slug,
			title,
			code,
			action: 'create',
			source: 'assistant',
			...agentProvenance(context),
		});
		yield* storyFolderQueries.saveStoryInPrivateRootSteps(userId, projectId, created.storyId);
		yield* storyImageQueries.linkStoryImagesSteps(created.storyId, images.imageIds);
		return created;
	});
	const created = { id: version.storyId, chatId, slug, isLive: false, cacheSchedule: null };
	return { ...(await classicResult(created, version, context)), story_id: version.storyId };
}

function alreadyExistsError(existingStory: DBStory): string {
	return `A story titled "${existingStory.title}" already exists in this conversation (id "${existingStory.id}"). Use "update" or "replace" on it, or pick another title.`;
}

async function updateClassicStory(
	input: story.Input,
	existingStory: DBStory,
	latest: ExistingStory,
	context: ToolContext,
): Promise<story.Output> {
	const { slug } = existingStory;
	if (!input.search || input.replace === undefined) {
		return fail(slug, '"search" and "replace" are required for the "update" action.', latest);
	}
	const searchIndex = latest.code.indexOf(input.search);
	if (searchIndex === -1) {
		return fail(slug, `Search string not found in story "${existingStory.title}".`, latest);
	}

	const splicedCode = `${latest.code.slice(0, searchIndex)}${input.replace}${latest.code.slice(
		searchIndex + input.search.length,
	)}`;
	return saveClassicVersion(existingStory, latest, context, {
		code: await carryOverTableFormatting(splicedCode, context.chatId),
		action: 'update',
	});
}

async function replaceClassicStory(
	input: story.Input,
	existingStory: DBStory,
	latest: ExistingStory,
	context: ToolContext,
): Promise<story.Output> {
	const { slug } = existingStory;
	if (!input.code) {
		return fail(slug, '"code" is required for the "replace" action.', latest);
	}

	return saveClassicVersion(existingStory, latest, context, {
		code: await carryOverTableFormatting(input.code, context.chatId),
		action: 'replace',
	});
}

/** Saves on top of the version the agent read, so a version someone saved meanwhile is never overwritten. */
async function saveClassicVersion(
	existingStory: DBStory,
	latest: ExistingStory,
	context: ToolContext,
	change: { code: string; action: 'update' | 'replace' },
): Promise<story.Output> {
	const { slug } = existingStory;
	const images = await classicStoryImages(existingStory.id, change.code, context);
	if ('error' in images) {
		return fail(slug, `Story "${existingStory.title}" was not saved. ${images.error}`, latest);
	}
	const chatId = await ensureStoryChat(existingStory, context);
	const queryCopy = await storyChatQueryCopy(context, chatId, extractQueryIds(change.code));
	try {
		const version = await runStepsInTransaction(function* () {
			const saved = yield* storyQueries.createStoryVersionSteps({
				chatId,
				slug,
				title: latest.title,
				...change,
				source: 'assistant',
				basedOnVersion: latest.version,
				...agentProvenance(context),
			});
			yield* saveStoryVersionAdditionsSteps(saved.storyId, { imageIds: images.imageIds, queryCopy });
			return saved;
		});
		return classicResult({ ...existingStory, chatId }, version, context);
	} catch (error) {
		if (error instanceof storyQueries.StoryVersionConflictError) {
			return fail(
				slug,
				`Story "${existingStory.title}" was changed by someone else while you edited it. Read its latest version and make your change again.`,
				latest,
			);
		}
		throw error;
	}
}

/** Like "publish" for a custom story, saving refuses the markdown images no viewer of the story could see. */
async function classicStoryImages(
	storyId: string | null,
	code: string,
	context: ToolContext,
): Promise<{ imageIds: string[] } | { error: string }> {
	const blockedImages = await findBlockedMarkdownImageSources(context.projectId, code);
	if (blockedImages.length > 0) {
		return { error: describeBlockedStoryImages(blockedImages) };
	}
	const attachments = await findStoryAttachmentsToLink(storyId, context.chatId, [code]);
	if (attachments.unknownSources.length > 0) {
		return { error: describeUnknownStoryAttachments(attachments.unknownSources) };
	}
	return { imageIds: attachments.imageIds };
}

async function classicResult(
	savedStory: StoryDataSource & { chatId: string },
	version: { version: number; code: string; title: string },
	context: ToolContext,
): Promise<story.Output> {
	const { slug: id, chatId: storyChatId } = savedStory;
	const queryIds = extractQueryIds(version.code);
	rememberStoryOfThisChat(context, storyChatId, id, version.title);
	const renderErrors = await checkClassicStoryData(
		savedStory,
		version.code,
		sameTurnQueryData(context.queryResults, queryIds),
	);
	return {
		_version: '1',
		success: true,
		id,
		version: version.version,
		code: version.code,
		title: version.title,
		...(await storyTemplateWarnings(context, version.code, storyChatId)),
		...(await storyBoardReports(context, version.code)),
		...unlinkedTables(version.code),
		...(renderErrors.length > 0 && { render_errors: renderErrors }),
	};
}

function sameTurnQueryData(
	queryResults: ReadonlyMap<string, QueryResult>,
	queryIds: Set<string>,
): Record<string, QueryResult> {
	return Object.fromEntries(
		[...queryIds].flatMap((queryId) => {
			const result = queryResults.get(queryId);
			return result ? [[queryId, result]] : [];
		}),
	);
}

function unlinkedTables(code: string): Pick<story.Output, 'unlinked_tables'> {
	const count = countMarkdownTables(code);
	return count > 0 ? { unlinked_tables: count } : {};
}

/** Markdown tables are counted by their divider row (`| --- | --- |`), outside code fences. */
function countMarkdownTables(code: string): number {
	let isInFence = false;
	let count = 0;
	for (const line of code.split('\n')) {
		if (/^\s*(```|~~~)/.test(line)) {
			isInFence = !isInFence;
		} else if (!isInFence && MARKDOWN_TABLE_DIVIDER.test(line)) {
			count += 1;
		}
	}
	return count;
}

/**
 * A custom story starts as a draft under /stories/<id>/; it has no version, and stays out of the
 * story library, until it is first published.
 */
async function createCustomStory(input: story.Input, slug: string, context: ToolContext): Promise<story.Output> {
	const { chatId } = context;
	const authoringError = customStoryAuthoringError(context.userGroupFeatures);
	if (authoringError) {
		return fail(slug, `${authoringError} Create a classic story instead.`);
	}
	if (!input.title) {
		return fail(slug, '"title" is required for the "create" action.');
	}
	const { title } = input;
	if (!isValidStorySlug(slug)) {
		return fail(slug, `The title "${title}" is too long: pick a shorter one.`);
	}
	const existingStory = await storyQueries.getStoryByChatAndSlug(chatId, slug);
	if (existingStory) {
		return fail(slug, alreadyExistsError(existingStory));
	}

	try {
		const { story: created, files } = await createCustomStoryDraft({
			chatId,
			slug,
			title,
			files: input.files ?? [],
		});
		rememberStoryArtifact(context, slug, title);
		return { ...customResult(slug, { title, version: 0 }, files), story_id: created.id };
	} catch (error) {
		return fail(slug, `Could not create story "${title}": ${(error as Error).message}`);
	}
}

/** The draft is built before any version is cut, so a published version always carries a working bundle. */
function runCustomStoryAction(input: story.Input, existingStory: DBStory, context: ToolContext): Promise<story.Output> {
	const { slug } = existingStory;
	const authoringError = customStoryAuthoringError(context.userGroupFeatures);
	if (authoringError) {
		return Promise.resolve(fail(slug, authoringError));
	}
	switch (input.action) {
		case 'publish':
			return publishCustomStory(existingStory, context);
		case 'delete_files':
			return deleteCustomStoryFiles(existingStory, input.paths ?? [], context);
		case 'revert':
			return revertCustomStoryDraft(existingStory, input.version, context);
		default:
			return Promise.resolve(
				fail(
					slug,
					`Story "${existingStory.title}" is a custom story: edit its files under /${STORIES_MOUNT}/${existingStory.id}/, then use "publish".`,
				),
			);
	}
}

async function deleteCustomStoryFiles(
	existingStory: DBStory,
	paths: string[],
	context: ToolContext,
): Promise<story.Output> {
	const { slug } = existingStory;
	const published = await publishedState(existingStory);
	if (paths.length === 0) {
		return fail(slug, '"paths" is required for "delete_files".', published);
	}
	let targets: string[];
	try {
		targets = paths.map((path) => normalizeStoryFilePath(toStoryFilePath(existingStory.id, path)));
	} catch (error) {
		return fail(slug, (error as Error).message, published);
	}
	let files: string[];
	try {
		files = await applyCustomStoryDraftChanges(existingStory.id, { files: [], deletePaths: targets });
	} catch (error) {
		return fail(slug, (error as Error).message, published);
	}
	await ensureStoryChat(existingStory, context);
	return {
		...customResult(slug, published, files),
		message: `Deleted ${targets.join(', ')} from the draft. Publish to make the change live.`,
	};
}

async function revertCustomStoryDraft(
	existingStory: DBStory,
	versionNumber: number | undefined,
	context: ToolContext,
): Promise<story.Output> {
	const { slug } = existingStory;
	const published = await publishedState(existingStory);
	const target =
		versionNumber === undefined
			? await storyQueries.getLatestVersionByStoryId(existingStory.id)
			: await storyQueries.getVersionByStoryIdAndNumber(existingStory.id, versionNumber);
	if (!target) {
		return fail(
			slug,
			versionNumber === undefined
				? `Story "${existingStory.title}" has no published version to revert to.`
				: `Story "${existingStory.title}" has no version ${versionNumber}.`,
			published,
		);
	}

	const files = await storyFileQueries.restoreDraftFromVersion(existingStory.id, target.id);
	await ensureStoryChat(existingStory, context);
	const isLatest = target.version === published.version;
	return {
		...customResult(
			slug,
			published,
			files.map((file) => file.path),
		),
		message: isLatest
			? `The draft is back to the published v${target.version}; there is nothing to publish.`
			: `The draft now holds the files of v${target.version}. Publish to make them live as a new version.`,
	};
}

async function publishedState(existingStory: DBStory): Promise<ExistingStory> {
	const latest = await storyQueries.getLatestVersionByStoryId(existingStory.id);
	return { code: '', version: latest?.version ?? 0, title: existingStory.title };
}

/** Accepts a path relative to the story root or the full `/stories/<id>/…` path the file tools use. */
function toStoryFilePath(storyId: string, path: string): string {
	const prefix = `/${STORIES_MOUNT}/${storyId}/`;
	const trimmed = path.trim();
	return trimmed.startsWith(prefix) ? trimmed.slice(prefix.length) : trimmed.replace(/^\.?\//, '');
}

async function publishCustomStory(existingStory: DBStory, context: ToolContext): Promise<story.Output> {
	const published = await publishedState(existingStory);
	try {
		const draft = await storyFileQueries.listDraftFiles(existingStory.id);
		if (draft.length === 0) {
			return fail(
				existingStory.slug,
				`Story "${existingStory.title}" has no files yet. Write them under /${STORIES_MOUNT}/${existingStory.id}/ first.`,
				published,
			);
		}

		const contents = draft.map((file) => file.content);
		const queryData = await draftQueryResults(existingStory.id, draft, context);
		const blockedImages = await findBlockedStoryImageSources(context.projectId, contents, queryData);
		if (blockedImages.length > 0) {
			return fail(existingStory.slug, blockedImagesError(existingStory.slug, blockedImages), published);
		}
		const attachments = await findStoryAttachmentsToLink(existingStory.id, context.chatId, contents);
		if (attachments.unknownSources.length > 0) {
			return fail(
				existingStory.slug,
				`Story "${existingStory.slug}" was not published. ${describeUnknownStoryAttachments(attachments.unknownSources)}`,
				published,
			);
		}

		await carryOverDataTableFormatting(existingStory.id, draft, context.chatId);
		const storyChatId = await ensureStoryChat(existingStory, context);
		const queryCopy = await storyChatQueryCopy(context, storyChatId, extractCustomStoryQueryIds(draft));
		const result = await publishCustomStoryDraft(
			existingStory,
			context,
			{ source: 'assistant', ...agentProvenance(context) },
			{ imageIds: attachments.imageIds, queryCopy },
		);
		if (!result.ok) {
			return {
				...fail(
					existingStory.slug,
					`Story "${existingStory.title}" does not build. Fix the files below and publish again.`,
					published,
				),
				format: 'custom',
				files: result.files,
				build_errors: result.buildErrors.map(redactSecrets),
			};
		}
		rememberStoryOfThisChat(context, storyChatId, existingStory.slug, existingStory.title);
		const renderErrors = await checkCustomStoryRender(existingStory.id, queryData);
		return {
			...customResult(existingStory.slug, { title: existingStory.title, version: result.version }, result.files),
			...(result.isUnchanged && {
				message: `The draft has the same files as v${result.version}, so no new version was published.`,
			}),
			...(renderErrors.length > 0 && { render_errors: renderErrors }),
		};
	} catch (error) {
		return fail(
			existingStory.slug,
			`Could not publish story "${existingStory.title}": ${(error as Error).message}`,
			published,
		);
	}
}

/** Queries this chat ran replace the story's rows when it publishes; the others keep the rows the story already reads. */
async function draftQueryResults(
	storyId: string,
	draft: { content: string }[],
	context: ToolContext,
): Promise<Record<string, StoryQueryResult>> {
	const queryIds = [...extractCustomStoryQueryIds(draft)];
	const results = await Promise.all(queryIds.map((queryId) => getQueryResult(context, queryId)));
	const fromChat: Record<string, QueryResult> = Object.fromEntries(
		queryIds.flatMap((queryId, index) => {
			const result = results[index];
			return result ? [[queryId, result]] : [];
		}),
	);
	const missingIds = queryIds.filter((queryId) => !fromChat[queryId]);
	const fromStory = missingIds.length > 0 ? await getStoredCustomStoryQueryDataByStoryId(storyId, missingIds) : {};
	return { ...fromStory, ...fromChat };
}

function blockedImagesError(slug: string, sources: string[]): string {
	return [
		`Story "${slug}" was not published. ${describeBlockedStoryImages(sources)}`,
		'If they agree, remove those images and what only exists to show them, from the code or by rerunning the query with execute_sql (same query_id) without their rows.',
		'Never add a placeholder or note, copy the allowed sources into the code, or swap the images for drawings without asking.',
	].join(' ');
}

function customResult(id: string, story: { title: string; version: number }, files: string[]): story.Output {
	return {
		_version: '1',
		success: true,
		id,
		version: story.version,
		code: '',
		title: story.title,
		format: 'custom',
		files,
	};
}

async function carryOverTableFormatting(code: string, chatId: string): Promise<string> {
	const formatsByQueryId = await getDisplayChartTableFormatsForChat(chatId);
	return injectTableFormatting(code, formatsByQueryId);
}

async function carryOverDataTableFormatting(storyId: string, draft: StoryFileInput[], chatId: string): Promise<void> {
	const formatsByQueryId = await getDisplayChartTableFormatsForChat(chatId);
	const files = draft.flatMap((file) => {
		const content = injectDataTableFormats(file.path, file.content, formatsByQueryId);
		return content === file.content ? [] : [{ path: file.path, content }];
	});
	if (files.length > 0) {
		await applyCustomStoryDraftChanges(storyId, { files, deletePaths: [] });
	}
}

function storyTemplateWarnings(
	context: ToolContext,
	code: string,
	storyChatId: string,
): Promise<{ template_warnings?: string[] }> {
	return templateWarningsOutput(() =>
		getStoryTemplateWarnings(storyChatId, code, sqlQueriesFromResults(context.queryResults), () =>
			describeSemanticLayerCached(context).catch(() => null),
		),
	);
}

/** A saved story may have been made outside any chat, through MCP, so its own queries and rows are what count. */
function savedStoryTemplateWarnings(
	context: ToolContext,
	savedStory: DBStory,
	code: string,
): Promise<{ template_warnings?: string[] }> {
	return templateWarningsOutput(() =>
		getSavedStoryTemplateWarnings(savedStory, code, () => describeSemanticLayerCached(context).catch(() => null)),
	);
}

/** The story version is already committed at this point, so a warning failure must not fail the tool. */
async function templateWarningsOutput(
	loadWarnings: () => Promise<string[]>,
): Promise<{ template_warnings?: string[] }> {
	try {
		const warnings = await loadWarnings();
		return warnings.length > 0 ? { template_warnings: warnings.map(redactSecrets) } : {};
	} catch (error) {
		console.error('Failed to compute story template warnings', error);
		return {};
	}
}

async function storyBoardReports(context: ToolContext, code: string): Promise<{ board_reports?: string[] }> {
	try {
		const reports = await reportStoryBoards(context, code);
		return reports.length > 0 ? { board_reports: reports } : {};
	} catch (error) {
		console.error('Failed to render the dbt Charts boards of a story', error);
		const reason = error instanceof Error ? error.message : String(error);
		return {
			board_reports: [
				redactSecrets(`The story is saved, but its dbt Charts boards could not be checked: ${reason}`),
			],
		};
	}
}

/** Only stories of this chat are its artifacts. */
function rememberStoryOfThisChat(context: ToolContext, storyChatId: string, id: string, title: string): void {
	if (storyChatId === context.chatId) {
		rememberStoryArtifact(context, id, title);
	}
}

/** Another chat's story needs the queries its new version uses, saved with that version. */
async function storyChatQueryCopy(
	context: ToolContext,
	storyChatId: string,
	queryIds: Set<string>,
): Promise<UpsertedMessage | null> {
	return storyChatId === context.chatId ? null : buildStoryChatQueryCopy(context, storyChatId, queryIds);
}

function agentProvenance(context: ToolContext): storyQueries.VersionProvenance {
	return { origin: 'agent', authorId: context.userId, sourceChatId: context.chatId };
}

function rememberStoryArtifact(context: ToolContext, id: string, title: string): void {
	const existing = context.generatedArtifacts.stories.find((story) => story.id === id);
	if (existing) {
		existing.title = title;
		return;
	}
	context.generatedArtifacts.stories.push({ id, title });
}
