import { isReadableSource, parseSourceLocation } from '@nao/shared/readable-source';
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { env } from '../env';
import { externalSourcePathsIn, rewriteExternalSourceLiterals } from '../utils/sql-file-paths';
import { getReadableSources, readSource, READABLE_SOURCES_SETTINGS } from './source-reader';

const MAX_SOURCE_FILES = 32;
const QUERY_SIZE_MULTIPLIER = 3;

interface ExternalFileAccess {
	sql: string;
	paths: string[];
	release: () => Promise<void>;
}

/** Keep Hive key=value directories verbatim; never materialize arbitrary remote path segments. */
function hivePartitionFolders(sourcePath: string): string[] {
	return sourcePath.split('/').slice(0, -1).filter((segment) => {
		if (!segment.includes('=') && !/%3d/i.test(segment)) {
			return false;
		}
		// Reject rather than sanitize: changing a key or value changes query results.
		// The conservative alphabet also excludes separators, traversal and encoded names.
		if (
			!/^[a-zA-Z0-9_-][a-zA-Z0-9_.-]*=[a-zA-Z0-9_.-]+$/.test(segment) ||
			segment.length > 160 ||
			segment.endsWith('.')
		) {
			throw new Error('Unsupported Hive partition folder in external source. Use simple key=value folder names.');
		}
		return true;
	});
}

/** Downloads exact, authorized objects outside DuckDB. Only the staged files are allowlisted. */
export async function openExternalSourceFiles(sql: string, projectId: string): Promise<ExternalFileAccess> {
	const sources = externalSourcePathsIn(sql);
	if (sources.length === 0) {
		return { sql, paths: [], release: async () => {} };
	}
	if (sources.length > MAX_SOURCE_FILES) {
		throw new Error(`A local query may read at most ${MAX_SOURCE_FILES} external files.`);
	}

	const readableSources = await getReadableSources(projectId);
	const partitions = new Map<string, string[]>();
	// Validate every source before making any network requests.
	for (const source of sources) {
		const location = parseSourceLocation(source);
		if (!location || !isReadableSource(source, readableSources)) {
			throw new Error(`nao cannot read this source in this project. Check ${READABLE_SOURCES_SETTINGS}.`);
		}
		if (/[*?\[\]{}]/.test(location.path)) {
			throw new Error('Wildcards are not supported for external sources. Name each file explicitly.');
		}
		partitions.set(source, hivePartitionFolders(location.path));
	}

	const maxFileBytes = Math.floor(env.NAO_STORAGE_MAX_FILE_SIZE_MB * 1024 * 1024);
	let remainingBytes = maxFileBytes * QUERY_SIZE_MULTIPLIER;
	const directory = await mkdtemp(path.join(tmpdir(), 'nao-source-'));
	const release = () => rm(directory, { recursive: true, force: true });
	const staged = new Map<string, string>();

	try {
		for (const source of sources) {
			const maxBytes = Math.min(maxFileBytes, remainingBytes);
			if (maxBytes <= 0) {
				throw new Error('External files exceed the local query size limit.');
			}
			const { bytes } = await readSource(source, readableSources, { maxBytes, accept: '*/*' });
			if (bytes.byteLength > maxBytes) {
				throw new Error('External files exceed the local query size limit.');
			}
			remainingBytes -= bytes.byteLength;
			// Preserve extensions (including .csv.gz) for DuckDB format/compression inference.
			// Never use an untrusted object name as a local filesystem path.
			const location = parseSourceLocation(source)!;
			const name = path.posix.basename(location.path).replace(/[^a-zA-Z0-9._-]/g, '_').slice(-160);
			const partitionDirectory = path.join(directory, ...partitions.get(source)!);
			await mkdir(partitionDirectory, { recursive: true, mode: 0o700 });
			const filePath = path.join(partitionDirectory, `${staged.size}-${name}`);
			await writeFile(filePath, bytes, { flag: 'wx', mode: 0o600 });
			staged.set(source, filePath);
		}
		return {
			sql: rewriteExternalSourceLiterals(sql, (source) => {
				const filePath = staged.get(source);
				if (!filePath) {
					throw new Error('External file was not staged.');
				}
				return filePath;
			}),
			paths: [...staged.values()],
			release,
		};
	} catch (error) {
		await release();
		throw error;
	}
}
