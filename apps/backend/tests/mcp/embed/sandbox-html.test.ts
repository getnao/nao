import '../../../src/env';

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

import { withMcpPreviewHeightReporting } from '../../../src/mcp/embed/sandbox-html';

describe('withMcpPreviewHeightReporting', () => {
	it.each([
		['a full document', '<html><body><div id="root"></div></body></html>'],
		['a document without a body tag', '<html>Custom story preview</html>'],
	])('adds height reporting to %s', (_case, html) => {
		expect(withMcpPreviewHeightReporting(html)).toEqual(expect.stringContaining('nao-embed-size'));
	});

	it('neutralizes viewport minimums without wrapping the exported body', () => {
		const html = withMcpPreviewHeightReporting(
			'<!doctype html><html><head><title>Custom</title></head><body><div id="root"></div></body></html>',
		);

		expect(html).toEqual(expect.stringContaining('data-nao-mcp-preview-height'));
		expect(html).toEqual(expect.stringContaining('html,body,#root{height:auto!important;min-height:0!important}'));
		expect(html).not.toEqual(expect.stringContaining('.nao-slides'));
		expect(html).not.toEqual(expect.stringContaining('.nao-canvas'));
		expect(html).toEqual(expect.stringContaining('if (window.innerWidth === lastWidth) return'));
		expect(html).toEqual(expect.stringContaining('<body><div id="root"></div>'));
		expect(html).not.toEqual(expect.stringContaining('nao-mcp-story-measure'));
		expect(html).not.toEqual(expect.stringContaining('ro.observe(document.documentElement)'));
		expect(html).not.toEqual(expect.stringContaining('e.scrollHeight'));
		expect(html).not.toEqual(expect.stringContaining('b.scrollHeight'));
	});
});
