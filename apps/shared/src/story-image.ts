import { marked } from 'marked';

import { IMAGE_ID_PATTERN } from './attachments';
import {
	BUCKET_SOURCE_PATTERN,
	isSourceWithin,
	MAX_SOURCE_LENGTH,
	normalizeReadableSource,
	parseSourceLocation,
} from './readable-source';
import type { StoryApp, StoryQueryResult } from './story-app';
import { type ResolvedStoryParameter, substituteStoryParameters } from './story-parameter-template';
import {
	getStoryParametersFromCode,
	type ParsedParameterBlock,
	type Segment,
	splitCodeIntoSegments,
} from './story-segments';
import { parseStoryTabs, stripStoryTabsMarkup } from './story-tabs';

export type StoryImageResult = { dataUri: string } | { error: string };

export const MAX_STORY_IMAGE_BYTES = 5 * 1024 * 1024;

export const MAX_STORY_IMAGES_PER_REQUEST = 10;

/** Images a downloaded story embeds, so the page stays under the snapshot size the server accepts. */
export const MAX_STORY_EXPORT_IMAGE_BYTES = 12 * 1024 * 1024;

/** Image sources travel in a GET query string, so a batch stays under the URL length the server accepts. */
const MAX_STORY_IMAGE_SOURCE_CHARS_PER_REQUEST = 2048;

/** Most links a scan finds are not images, so the scan stops before a story full of links costs much. */
const MAX_STORY_IMAGE_CANDIDATES = 200;

const PARAMETER_MARKER_PREFIX = 'nao-story-parameter-';
const MAX_PARAMETER_IMAGE_SOURCES = 200;

const STORY_IMAGE_MEDIA_TYPES: Record<string, string> = {
	png: 'image/png',
	jpg: 'image/jpeg',
	jpeg: 'image/jpeg',
	gif: 'image/gif',
	webp: 'image/webp',
	avif: 'image/avif',
	svg: 'image/svg+xml',
	bmp: 'image/bmp',
	ico: 'image/x-icon',
};

const STORY_ATTACHMENT_SCHEME = 'attachment://';
const STORY_ATTACHMENT_PATTERN = new RegExp(`(["'\`])${STORY_ATTACHMENT_SCHEME}(${IMAGE_ID_PATTERN})\\1`, 'g');
const STORY_ATTACHMENT_SOURCE_PATTERN = new RegExp(`^${STORY_ATTACHMENT_SCHEME}(${IMAGE_ID_PATTERN})$`);
const SOURCE_CANDIDATE_PATTERN = /\b(?:gs|s3|https):\/\/[^\s"'`<>()[\]{}\\^|]+/gi;
const QUOTED_SOURCE_PATTERN = /(["'`])((?:gs|s3):\/\/[^"'`\n]+|https:\/\/[^"'`\s]+)\1/gi;
const WHOLE_HTTPS_SOURCE_PATTERN = /^https:\/\/\S+$/i;
const WEB_SOURCE_PATTERN = /^https?:\/\//i;
const LINK_ATTRIBUTE_PATTERN = /\bhref\s*[=:]\s*\{?\s*(["'`])[^"'`\n]*\1/gi;
const DIRECT_IMAGE_SOURCE_PATTERN =
	/(?:<Image\b[^>]*?\bsrc=\{?\s*|\.image\(\s*)(["'`])((?:gs|s3|https):\/\/[^"'`\n]+)\1/g;
const TRAILING_PUNCTUATION = /[.,;:!?]+$/;
const IMAGE_CALL_PATTERN = /\bImage\b|\.image\(/;
const TEMPLATE_EXPRESSION_PATTERN = /\$\{([^}]*)\}/;
const ROW_FIELD_PATTERN = /^\s*[A-Za-z_$][\w$]*(?:\??\.[A-Za-z_$][\w$]*)*\s*$/;
const ROW_FIELD_SEPARATOR = /\??\./;
const IDENTIFIER_PATTERN = /^[A-Za-z_$][\w$]*$/;
const PROPERTY_ACCESS_PATTERN = /\??\.\s*([A-Za-z_$][\w$]*)/g;

type StoryRow = Record<string, unknown>;

/** Data and blob URLs already live in the frame: the story shows them without asking the host. */
export function isInlineStoryImage(src: string): boolean {
	return /^(data|blob):/i.test(src);
}

/** An image the user attached in a chat, which a story shows once publishing has linked it to the story. */
export function storyAttachmentSource(imageId: string): string {
	return `${STORY_ATTACHMENT_SCHEME}${imageId}`;
}

export function storyAttachmentId(src: string): string | null {
	return STORY_ATTACHMENT_SOURCE_PATTERN.exec(src)?.[1] ?? null;
}

/** Bundles are scanned too, so markdown is only parsed in code that names an attachment. */
export function findStoryAttachmentIds(code: string[]): string[] {
	const imageIds = code.flatMap((text) => {
		if (!text.includes(STORY_ATTACHMENT_SCHEME)) {
			return [];
		}
		return [
			...[...text.matchAll(STORY_ATTACHMENT_PATTERN)].map((match) => match[2]),
			...findClassicStoryImageSources(text).flatMap((src) => storyAttachmentId(src) ?? []),
		];
	});
	return [...new Set(imageIds)];
}

/** A reader can pick any option of a parameter, so a link with `{{ params.<id> }}` names one image per option. */
export function findClassicStoryImageSources(code: string): string[] {
	const parameters = getStoryParametersFromCode(code);
	const markers = Object.fromEntries(parameters.map((parameter, index) => [parameter.id, parameterMarker(index)]));
	const sources = findMarkdownImageSources(substituteStoryParameters(code, markers));
	return [...new Set(sources.flatMap((src) => fillParameterMarkers(src, parameters)))];
}

/**
 * The images a classic story shows in markdown, read as the story renders it: each markdown block on its own, layout
 * tags set aside, references count, code does not.
 */
export function findMarkdownImageSources(code: string): string[] {
	const sources = new Set<string>();
	for (const markdown of renderedMarkdownBlocks(code)) {
		marked.walkTokens(marked.lexer(markdown), (token) => {
			if (token.type === 'image') {
				sources.add(token.href.trim());
			}
		});
	}
	return [...sources];
}

/** nao reads these images for whoever views the story, so a web image shows only from a source an admin allowed. */
export function isHostReadStoryImage(src: string): boolean {
	return storyAttachmentId(src) !== null || BUCKET_SOURCE_PATTERN.test(src) || WEB_SOURCE_PATTERN.test(src);
}

export function storyAppCode(app: StoryApp): string[] {
	return app.kind === 'html' ? [app.bundle, app.pageShell] : [app.bundle];
}

/**
 * Most links in query rows are not images, so rows only count when the code shows images. A template link is filled
 * from every query's rows, since the scan cannot tell which query it reads: some filled links are never shown.
 */
export function findStoryImageSources(
	code: string[],
	queries: Record<string, StoryQueryResult>,
	{
		isWanted = () => true,
		fillsTemplates = true,
	}: { isWanted?: (src: string) => boolean; fillsTemplates?: boolean } = {},
): string[] {
	const showsImages = code.some((text) => IMAGE_CALL_PATTERN.test(text));
	const rows = showsImages && fillsTemplates ? collectRows(queries) : [];
	const rowValues = showsImages ? collectStrings(queries) : [];
	const candidates = [...code.flatMap((text) => linksInCode(text, rows)), ...rowValues.flatMap(linksInValue)];
	const sources = new Set<string>();
	for (const candidate of candidates) {
		if (candidate.length <= MAX_SOURCE_LENGTH && isWanted(candidate)) {
			sources.add(candidate);
		}
		if (sources.size >= MAX_STORY_IMAGE_CANDIDATES) {
			break;
		}
	}
	return [...sources];
}

/** The images a downloaded or printed story embeds: the attached images it shows, then the images its sources name. */
export function findEmbeddableStoryImageSources(
	code: string[],
	queries: Record<string, StoryQueryResult>,
	options?: { isWanted?: (src: string) => boolean },
): string[] {
	return [
		...findStoryAttachmentIds(code).map(storyAttachmentSource),
		...findStoryImageSources(code, queries, options),
	];
}

/** Links written straight into `<Image src>` or `.image()`, which show an image whatever their file name. */
export function findDirectStoryImageSources(code: string[]): string[] {
	const sources = code.flatMap((text) => [...text.matchAll(DIRECT_IMAGE_SOURCE_PATTERN)].map((match) => match[2]));
	return [...new Set(sources.filter(isLiteralImageSource))];
}

/** Template links that show an image, like `gs://bucket/${row.key}.png`, whose rows are only known when the story runs. */
export function findStoryImageTemplates(code: string[]): string[] {
	const direct = code.flatMap((text) => [...text.matchAll(DIRECT_IMAGE_SOURCE_PATTERN)].map((match) => match[2]));
	const named = code.flatMap(templatesInCode).filter((template) => storyImageMediaTypeFromPath(template) !== null);
	return [...new Set([...direct, ...named])].filter((source) => source.includes('${'));
}

/**
 * A template computing its link, like `${encodeURIComponent(row.key)}`, only resolves when the story runs, so a link
 * counts when one row fills every expression from the columns that expression names, as written or URL-encoded.
 */
export function isStoryImageFilledFromRows(
	src: string,
	templates: string[],
	queries: Record<string, StoryQueryResult>,
): boolean {
	const rows = collectRows(queries);
	return templates.some((template) => {
		const literals = templateLiterals(template);
		const fields = templateExpressions(template).map(expressionFields);
		if (!src.startsWith(literals[0]) || fields.some((named) => named.length === 0)) {
			return false;
		}
		return rows.some((row) =>
			matchesFilledTemplate(
				src,
				literals[0].length,
				literals,
				fields.map((named) => fieldValues(row, named)),
			),
		);
	});
}

/** Blocked whatever its rows hold: no readable source sits inside or around the folder its fixed start names. */
export function isStoryImageTemplateBlocked(template: string, readableSources: string[]): boolean {
	const fixedStart = template.slice(0, template.indexOf('${'));
	const folder = normalizeReadableSource(fixedStart.slice(0, fixedStart.lastIndexOf('/') + 1));
	if (!folder) {
		return false;
	}
	return (
		!isSourceWithin(folder, readableSources) && !readableSources.some((entry) => isSourceWithin(entry, [folder]))
	);
}

/**
 * Reads the images batch by batch and keeps what loaded. An image that does not fit the export budget is left out
 * while the smaller ones of its batch still go in, and no further batch is read.
 */
export async function readEmbeddableStoryImages(
	sources: string[],
	readBatch: (batch: string[]) => Promise<Record<string, StoryImageResult>>,
): Promise<Record<string, string>> {
	const images: Record<string, string> = {};
	let remainingBytes = MAX_STORY_EXPORT_IMAGE_BYTES;
	for (const batch of chunkStoryImageSources(sources)) {
		const results = await readBatch(batch).catch(() => ({}));
		let isBudgetSpent = false;
		for (const [src, result] of Object.entries(results)) {
			if (!('dataUri' in result)) {
				continue;
			}
			if (result.dataUri.length > remainingBytes) {
				isBudgetSpent = true;
				continue;
			}
			remainingBytes -= result.dataUri.length;
			images[src] = result.dataUri;
		}
		if (isBudgetSpent || remainingBytes === 0) {
			return images;
		}
	}
	return images;
}

export function storyImageMediaTypeFromPath(path: string): string | null {
	const extension = path.split('?')[0].split('.').pop()?.toLowerCase();
	return extension ? (STORY_IMAGE_MEDIA_TYPES[extension] ?? null) : null;
}

export function isStoryImageMediaType(mediaType: string): boolean {
	return Object.values(STORY_IMAGE_MEDIA_TYPES).includes(mediaType);
}

function parameterMarker(index: number): ResolvedStoryParameter {
	return { value: `${PARAMETER_MARKER_PREFIX}${index}-value`, label: `${PARAMETER_MARKER_PREFIX}${index}-label` };
}

function fillParameterMarkers(src: string, parameters: ParsedParameterBlock[]): string[] {
	return parameters.reduce(
		(sources, parameter, index) => {
			const { value, label } = parameterMarker(index);
			return sources
				.flatMap((source) =>
					source.includes(value) || source.includes(label)
						? parameter.options.map((option) =>
								source.replaceAll(value, option.value).replaceAll(label, option.label),
							)
						: [source],
				)
				.slice(0, MAX_PARAMETER_IMAGE_SOURCES);
		},
		[src],
	);
}

function linksInText(text: string): string[] {
	return [...text.matchAll(SOURCE_CANDIDATE_PATTERN)]
		.map((match) => match[0].replace(TRAILING_PUNCTUATION, ''))
		.filter((candidate) => parseSourceLocation(candidate) !== null);
}

/** A link's `href` shows no image, and image paths often hold spaces or brackets, so a quoted link is kept whole. */
function linksInCode(text: string, rows: StoryRow[]): string[] {
	const quoted: string[] = [];
	const unquoted = text
		.replace(LINK_ATTRIBUTE_PATTERN, ' ')
		.replace(QUOTED_SOURCE_PATTERN, (_match, quote: string, source: string) => {
			quoted.push(...(quote === '`' ? fillTemplateFromRows(source, rows) : [source]));
			return ' ';
		});
	return [...quoted.filter(isLiteralImageSource), ...linksInText(unquoted)];
}

function templatesInCode(text: string): string[] {
	return [...text.replace(LINK_ATTRIBUTE_PATTERN, ' ').matchAll(QUOTED_SOURCE_PATTERN)]
		.filter(([, quote, source]) => quote === '`' && source.includes('${'))
		.map(([, , source]) => source);
}

/**
 * A template literal like `gs://bucket/${row.key}.png` names one object per row, read from the row's `key` column.
 * Property names survive the bundler's renaming; any other expression only resolves when the story runs.
 */
function fillTemplateFromRows(template: string, rows: StoryRow[]): string[] {
	const parts = template.split(TEMPLATE_EXPRESSION_PATTERN);
	if (parts.length === 1) {
		return [template];
	}
	const literals = templateLiterals(template);
	const fields = parts.filter((_part, index) => index % 2 === 1).map(rowField);
	if (!fields.every((field): field is string => field !== null)) {
		return [];
	}
	return rows.flatMap((row) => {
		const values = fields.map((field) => row[field]);
		if (!values.every(isTemplateValue)) {
			return [];
		}
		return [literals.reduce((source, literal, index) => `${source}${values[index - 1]}${literal}`)];
	});
}

function templateLiterals(template: string): string[] {
	return template.split(TEMPLATE_EXPRESSION_PATTERN).filter((_part, index) => index % 2 === 0);
}

function templateExpressions(template: string): string[] {
	return template.split(TEMPLATE_EXPRESSION_PATTERN).filter((_part, index) => index % 2 === 1);
}

/** The columns an expression reads: `row.key` and `encodeURIComponent(row.key)` read `key`, a bare `key` reads `key`. */
function expressionFields(expression: string): string[] {
	const trimmed = expression.trim();
	if (IDENTIFIER_PATTERN.test(trimmed)) {
		return [trimmed];
	}
	return [...trimmed.matchAll(PROPERTY_ACCESS_PATTERN)].map((match) => match[1]);
}

function fieldValues(row: StoryRow, fields: string[]): string[] {
	return fields.flatMap((field) => {
		const value = Object.hasOwn(row, field) ? row[field] : undefined;
		return isTemplateValue(value) ? [String(value), encodeURIComponent(String(value))] : [];
	});
}

/** Every value is tried for each expression in turn, so a value holding the next fixed part, like a `/`, still matches. */
function matchesFilledTemplate(src: string, start: number, literals: string[], values: string[][], index = 0): boolean {
	if (index === values.length) {
		return start === src.length;
	}
	const next = literals[index + 1];
	return values[index].some(
		(value) =>
			value !== '' &&
			src.startsWith(`${value}${next}`, start) &&
			matchesFilledTemplate(src, start + value.length + next.length, literals, values, index + 1),
	);
}

function rowField(expression: string): string | null {
	return ROW_FIELD_PATTERN.test(expression) ? (expression.trim().split(ROW_FIELD_SEPARATOR).at(-1) ?? null) : null;
}

function isTemplateValue(value: unknown): value is string | number | bigint {
	return typeof value === 'string' || typeof value === 'number' || typeof value === 'bigint';
}

/** A template literal left unresolved names no real object until it runs. */
function isLiteralImageSource(source: string): boolean {
	return !source.includes('${') && parseSourceLocation(source) !== null;
}

/** Image paths often hold spaces or brackets, so a row value that is a whole link is kept as it is. */
function linksInValue(value: string): string[] {
	const whole = value.trim();
	const isWholeLink = BUCKET_SOURCE_PATTERN.test(whole) || WHOLE_HTTPS_SOURCE_PATTERN.test(whole);
	return isWholeLink && parseSourceLocation(whole) ? [whole] : linksInText(value);
}

function collectRows(queries: Record<string, StoryQueryResult>): StoryRow[] {
	return Object.values(queries).flatMap((result) => result.data.filter(isRow));
}

function isRow(value: unknown): value is StoryRow {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function collectStrings(value: unknown): string[] {
	if (typeof value === 'string') {
		return [value];
	}
	if (value !== null && typeof value === 'object') {
		return Object.values(value).flatMap(collectStrings);
	}
	return [];
}

function chunkStoryImageSources(sources: string[]): string[][] {
	const chunks: string[][] = [];
	let chunkChars = 0;
	for (const source of sources) {
		const current = chunks.at(-1);
		if (
			!current ||
			current.length >= MAX_STORY_IMAGES_PER_REQUEST ||
			chunkChars + source.length > MAX_STORY_IMAGE_SOURCE_CHARS_PER_REQUEST
		) {
			chunks.push([source]);
			chunkChars = source.length;
			continue;
		}
		current.push(source);
		chunkChars += source.length;
	}
	return chunks;
}

/** Each tab is split into blocks on its own, as the story page shows one tab at a time. */
function renderedMarkdownBlocks(code: string): string[] {
	const tabs = parseStoryTabs(code);
	const views = tabs?.length ? tabs.map((tab) => tab.innerCode) : [stripStoryTabsMarkup(code)];
	return views.flatMap((view) => markdownSegmentContents(splitCodeIntoSegments(view)));
}

function markdownSegmentContents(segments: Segment[]): string[] {
	return segments.flatMap((segment) => {
		if (segment.type === 'markdown') {
			return [segment.content];
		}
		return segment.type === 'grid' ? markdownSegmentContents(segment.children) : [];
	});
}
