import { describe, expect, it, vi } from 'vitest';

vi.mock('../../src/env', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/env')>();
	return { ...actual, env: { ...actual.env, NAO_READABLE_BUCKETS: ['gs://acme-assets/marketing'] } };
});
vi.mock('../../src/queries/project.queries', () => ({ getAgentSettings: vi.fn() }));
vi.mock('../../src/utils/safe-fetch', () => ({ safeFetchBytes: vi.fn() }));

import { readableSourcesFromSettings, readSource } from '../../src/services/source-reader';
import * as safeFetchModule from '../../src/utils/safe-fetch';

const OPTIONS = { maxBytes: 1024, accept: '*/*' };

describe('readableSourcesFromSettings', () => {
	it('keeps https hosts and only the buckets inside the operator ceiling', () => {
		const readableSources = [
			'https://cdn.acme.com',
			'gs://acme-assets/marketing/2026',
			'gs://acme-assets',
			's3://x-y-z',
		];
		expect(readableSourcesFromSettings({ readableSources })).toEqual([
			'https://cdn.acme.com',
			'gs://acme-assets/marketing/2026',
		]);
	});
});

describe('readSource', () => {
	it('enforces the operator ceiling even if passed a broader project list', async () => {
		await expect(readSource('gs://acme-assets/private/a.csv', ['gs://acme-assets'], OPTIONS)).rejects.toThrow(
			/cannot read/,
		);
	});

	it('refuses a source outside the readable sources without reading it', async () => {
		vi.mocked(safeFetchModule.safeFetchBytes).mockClear();
		await expect(readSource('https://evil.com/data.csv', ['https://cdn.acme.com'], OPTIONS)).rejects.toThrow(
			/cannot read/,
		);
		expect(safeFetchModule.safeFetchBytes).not.toHaveBeenCalled();
	});

	it('refuses an https link that redirects off the readable sources', async () => {
		vi.mocked(safeFetchModule.safeFetchBytes).mockResolvedValue({
			bytes: Buffer.from('a'),
			contentType: 'text/csv',
			url: 'https://evil.com/data.csv',
		});
		await expect(readSource('https://cdn.acme.com/data.csv', ['https://cdn.acme.com'], OPTIONS)).rejects.toThrow(
			/redirected/,
		);
	});
});
