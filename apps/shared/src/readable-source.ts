type SourceScheme = 'gs' | 's3' | 'https';

export interface SourceLocation {
	scheme: SourceScheme;
	host: string;
	path: string;
}

export const MAX_READABLE_SOURCES = 50;

export const MAX_SOURCE_LENGTH = 2048;

export const READABLE_SOURCE_FORMAT_MESSAGE =
	'Use https://host, gs://bucket or s3://bucket, optionally followed by a path.';

export const BUCKET_SOURCE_PATTERN = /^(gs|s3):\/\/([^/?#]+)(\/[^?#]*)?$/i;

const BUCKET_PATTERN = /^[a-z0-9][a-z0-9._-]{1,220}[a-z0-9]$/;
const ENCODED_SEPARATOR_PATTERN = /%2f|%5c/i;

export function normalizeReadableSource(raw: string): string | null {
	const location = parseLocation(raw.trim(), { isListEntry: true });
	return location ? `${location.scheme}://${location.host}${location.path}` : null;
}

export function parseSourceLocation(src: string): SourceLocation | null {
	return parseLocation(src.trim(), { isListEntry: false });
}

/** An entry covers its host or bucket, or only the objects below its path when it has one. */
export function isReadableSource(src: string, readableSources: string[]): boolean {
	const location = parseSourceLocation(src);
	return location !== null && isCoveredBy(location, readableSources);
}

/** Whether a list entry sits inside one of the broader entries, as a bucket inside the operator's buckets. */
export function isSourceWithin(entry: string, broaderSources: string[]): boolean {
	const location = parseLocation(entry.trim(), { isListEntry: true });
	return location !== null && isCoveredBy(location, broaderSources);
}

function isCoveredBy(location: SourceLocation, entries: string[]): boolean {
	return entries.some((entry) => {
		const readable = parseLocation(entry, { isListEntry: true });
		return (
			readable !== null &&
			readable.scheme === location.scheme &&
			readable.host === location.host &&
			isBelowPath(location.path, readable.path)
		);
	});
}

function parseLocation(raw: string, { isListEntry }: { isListEntry: boolean }): SourceLocation | null {
	const bucket = raw.match(BUCKET_SOURCE_PATTERN);
	if (bucket) {
		const scheme = bucket[1].toLowerCase() as 'gs' | 's3';
		return parseBucketLocation(scheme, bucket[2], bucket[3] ?? '', isListEntry);
	}
	return parseHttpsLocation(raw, isListEntry);
}

/** Object keys are flat names, but `.` and `..` segments are refused so no client can read them as a way up. */
function parseBucketLocation(
	scheme: 'gs' | 's3',
	rawBucket: string,
	path: string,
	isListEntry: boolean,
): SourceLocation | null {
	const host = rawBucket.toLowerCase();
	const hasDotSegment = path
		.split('/')
		.slice(1)
		.some((segment) => segment === '.' || segment === '..');
	const hasKey = path.length > 1;
	if (!BUCKET_PATTERN.test(host) || hasDotSegment || (!isListEntry && !hasKey)) {
		return null;
	}
	return { scheme, host, path: path === '/' ? '' : path };
}

/** An encoded `/` or `\` would pass the prefix check here, then be decoded into a way up by many servers. */
function parseHttpsLocation(raw: string, isListEntry: boolean): SourceLocation | null {
	let url: URL;
	try {
		url = new URL(raw);
	} catch {
		return null;
	}
	const isPlainHttps = url.protocol === 'https:' && !url.username && !url.password && url.hostname !== '';
	if (!isPlainHttps || ENCODED_SEPARATOR_PATTERN.test(url.pathname)) {
		return null;
	}
	if (isListEntry ? url.search || url.hash : url.pathname === '/') {
		return null;
	}
	return { scheme: 'https', host: url.host.toLowerCase(), path: url.pathname === '/' ? '' : url.pathname };
}

function isBelowPath(path: string, prefix: string): boolean {
	if (prefix === '') {
		return true;
	}
	const folder = prefix.endsWith('/') ? prefix : `${prefix}/`;
	return path === prefix || path.startsWith(folder);
}
