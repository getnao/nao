import { readFile, stat } from 'node:fs/promises';

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/services/source-reader', () => ({
	getReadableSources: vi.fn(),
	readSource: vi.fn(),
	READABLE_SOURCES_SETTINGS: 'Readable sources',
}));
vi.mock('../../src/env', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/env')>();
	return { ...actual, env: { ...actual.env, NAO_STORAGE_MAX_FILE_SIZE_MB: 1 } };
});

import { openExternalSourceFiles } from '../../src/services/external-source-files';
import { getReadableSources, readSource } from '../../src/services/source-reader';

const sources = ['https://example.com/data', 'gs://acme-data/sales', 's3://acme-data/sales'];

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(getReadableSources).mockResolvedValue(sources);
	vi.mocked(readSource).mockResolvedValue({ bytes: Buffer.from('value\n42\n'), contentType: 'text/csv' });
});

describe('openExternalSourceFiles', () => {
	it('does not access settings for ordinary queries', async () => {
		const access = await openExternalSourceFiles('SELECT 1', 'project-1');
		expect(access.paths).toEqual([]);
		expect(getReadableSources).not.toHaveBeenCalled();
		await access.release();
	});

	it.each([
		'https://example.com/data/sales.csv?version=1',
		'gs://acme-data/sales/sales.csv',
		's3://acme-data/sales/sales.csv',
	])('stages and rewrites %s, then deletes the file', async (source) => {
		const access = await openExternalSourceFiles(`SELECT * FROM read_csv(['${source}', '${source}'])`, 'project-1');
		try {
			expect(getReadableSources).toHaveBeenCalledWith('project-1');
			expect(readSource).toHaveBeenCalledTimes(1);
			expect(access.paths).toHaveLength(1);
			expect(access.paths[0]).toMatch(/\.csv$/);
			expect(await readFile(access.paths[0], 'utf8')).toBe('value\n42\n');
			expect(access.sql).toContain(access.paths[0]);
			expect(access.sql).not.toContain(source);
		} finally {
			await access.release();
		}
		await expect(stat(access.paths[0])).rejects.toMatchObject({ code: 'ENOENT' });
	});

	it('preserves nested Hive partitions and separates files with identical basenames', async () => {
		const access = await openExternalSourceFiles(
			"SELECT year, month FROM read_parquet(['s3://acme-data/sales/year=2025/month=01/a.parquet', 's3://acme-data/sales/year=2026/month=01/a.parquet'], hive_partitioning=true)",
			'p',
		);
		try {
			expect(access.paths[0]).toMatch(/year=2025[\\/]month=01[\\/]0-a\.parquet$/);
			expect(access.paths[1]).toMatch(/year=2026[\\/]month=01[\\/]1-a\.parquet$/);
			for (const file of access.paths) {
				expect(access.sql).toContain(file);
				expect(await readFile(file, 'utf8')).toBe('value\n42\n');
			}
		} finally {
			await access.release();
		}
		for (const file of access.paths) {
			await expect(stat(file)).rejects.toMatchObject({ code: 'ENOENT' });
		}
	});

	it.each(['year=hello%20world', 'year%3D2025', 'year=bad\\name', 'year='])(
		'rejects unsupported Hive folder %s before downloading',
		async (folder) => {
			await expect(
				openExternalSourceFiles(`SELECT * FROM read_parquet('s3://acme-data/sales/${folder}/a.parquet')`, 'p'),
			).rejects.toThrow(/Unsupported Hive partition folder/);
			expect(readSource).not.toHaveBeenCalled();
		},
	);

	it.each(['https://evil.com/a.csv', 's3://acme-data/private/a.csv', 'gs://acme-data/sales/*.csv'])(
		'rejects %s before downloading any file',
		async (source) => {
			await expect(
				openExternalSourceFiles(`SELECT * FROM read_csv(['https://example.com/data/a.csv', '${source}'])`, 'p'),
			).rejects.toThrow();
			expect(readSource).not.toHaveBeenCalled();
		},
	);

	it('enforces the aggregate size budget', async () => {
		vi.mocked(readSource).mockResolvedValue({ bytes: Buffer.alloc(1024 * 1024), contentType: undefined });
		const files = [1, 2, 3, 4].map((n) => `'https://example.com/data/${n}.csv'`).join(', ');
		await expect(openExternalSourceFiles(`SELECT * FROM read_csv([${files}])`, 'p')).rejects.toThrow(/size limit/);
		expect(readSource).toHaveBeenCalledTimes(3);
	});

	it('enforces a per-file limit even if a reader returns too much', async () => {
		vi.mocked(readSource).mockResolvedValue({ bytes: Buffer.alloc(1024 * 1024 + 1), contentType: undefined });
		await expect(openExternalSourceFiles("SELECT * FROM read_csv('https://example.com/data/a.csv')", 'p'))
			.rejects.toThrow(/size limit/);
	});
});
