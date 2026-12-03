import { describe, expect, it } from 'vitest';

import { isReadableSource, isSourceWithin, normalizeReadableSource } from '../src/readable-source';

const READABLE = ['https://cdn.acme.com/brand', 'gs://acme-assets/marketing/', 's3://acme-products'];

describe('isReadableSource', () => {
	it.each([
		['https://cdn.acme.com/brand/logo.png', true],
		['gs://acme-assets/marketing/2026/hero.jpg', true],
		['s3://acme-products/sku/42.webp', true],
		['https://cdn.acme.com.evil.com/brand/logo.png', false],
		['https://cdn.acme.com/branding/logo.png', false],
		['gs://acme-assets/finance/q3.png', false],
		['gs://acme-products/sku/42.webp', false],
		['https://cdn.acme.com/brand/../secret.png', false],
		['gs://acme-assets/marketing/../finance/q3.png', false],
		['https://user:pass@cdn.acme.com/brand/logo.png', false],
		['http://cdn.acme.com/brand/logo.png', false],
		['https://cdn.acme.com/brand/..%2Fsecret.png', false],
	])('%s → %s', (src, readable) => {
		expect(isReadableSource(src, READABLE)).toBe(readable);
	});
});

describe('normalizeReadableSource', () => {
	it.each([
		[' HTTPS://CDN.Acme.com/ ', 'https://cdn.acme.com'],
		['GS://Acme-Assets/marketing/', 'gs://acme-assets/marketing/'],
		['cdn.acme.com', null],
		['https://cdn.acme.com/?token=1', null],
		['gs://', null],
	])('%s → %s', (raw, normalized) => {
		expect(normalizeReadableSource(raw)).toBe(normalized);
	});
});

describe('isSourceWithin', () => {
	it.each([
		['gs://acme-assets/marketing/2026', true],
		['gs://acme-assets', false],
		['s3://acme-products/sku', true],
		['s3://other-bucket', false],
	])('%s → %s', (entry, within) => {
		expect(isSourceWithin(entry, READABLE)).toBe(within);
	});
});
