import {
	BUCKET_SOURCE_PATTERN,
	isSourceWithin,
	MAX_SOURCE_LENGTH,
	normalizeReadableSource,
	parseSourceLocation,
} from './readable-source';
import type { StoryApp, StoryQueryResult } from './story-app';

export type StoryImageResult = { dataUri: string } | { error: string };

export const MAX_STORY_IMAGE_BYTES = 5 * 1024 * 1024;

export const MAX_STORY_IMAGES_PER_REQUEST = 10;

/** Images a downloaded story embeds, so the page stays under the snapshot size the server accepts. */
export const MAX_STORY_EXPORT_IMAGE_BYTES = 12 * 1024 * 1024;

/** Image sources travel in a GET query string, so a batch stays under the URL length the server accepts. */
const MAX_STORY_IMAGE_SOURCE_CHARS_PER_REQUEST = 2048;

/** Most links a scan finds are not images, so the scan stops before a story full of links costs much. */
const MAX_STORY_IMAGE_CANDIDATES = 200;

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

const SOURCE_CANDIDATE_PATTERN = /\b(?:gs|s3|https):\/\/[^\s"'`<>()[\]{}\\^|]+/gi;
const QUOTED_SOURCE_PATTERN = /(["'`])((?:gs|s3):\/\/[^"'`\n]+|https:\/\/[^"'`\s]+)\1/gi;
const WHOLE_HTTPS_SOURCE_PATTERN = /^https:\/\/\S+$/i;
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

/** Reads the images batch by batch, keeps what loaded and stops once the export budget is spent. */
export async function readEmbeddableStoryImages(
	sources: string[],
	readBatch: (batch: string[]) => Promise<Record<string, StoryImageResult>>,
): Promise<Record<string, string>> {
	const images: Record<string, string> = {};
	let totalBytes = 0;
	for (const batch of chunkStoryImageSources(sources)) {
		const results = await readBatch(batch).catch(() => ({}));
		for (const [src, result] of Object.entries(results)) {
			if (!('dataUri' in result)) {
				continue;
			}
			totalBytes += result.dataUri.length;
			if (totalBytes > MAX_STORY_EXPORT_IMAGE_BYTES) {
				return images;
			}
			images[src] = result.dataUri;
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
