import '../../../src/env';

import { describe, expect, it, vi } from 'vitest';

vi.mock('../../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

import { shouldPostPreviewHeight, withMcpPreviewHeightReporting } from '../../../src/mcp/embed/sandbox-html';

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
		expect(html).toEqual(expect.stringContaining('shouldPostPreviewHeight'));
	});
});

describe('shouldPostPreviewHeight', () => {
	it.each([
		['posts the first measurement', 630, 640, 0, true],
		['ignores a 100vh stage that still fills the iframe', 652, 662, 630, false],
		['posts when content grows inside a stable iframe', 730, 640, 630, true],
		['posts content growth that only coincidentally matches the iframe delta', 1392, 1032, 1000, true],
		['posts when content is taller than the iframe beyond measurement padding', 1070, 1032, 1000, true],
		['ignores overflow that is only the 6px measurement padding', 1038, 1032, 1000, false],
	])('%s', (_case, measured, viewport, lastPosted, expected) => {
		expect(shouldPostPreviewHeight(measured, viewport, lastPosted)).toBe(expected);
	});

	it('settles while a 100vh slide stage ratchets with the iframe', () => {
		const posted: number[] = [];
		let lastPosted = 0;
		let viewport = 640;

		for (let round = 0; round < 8; round++) {
			const measured = viewport - 16 + 6;
			if (shouldPostPreviewHeight(measured, viewport, lastPosted)) {
				posted.push(measured);
				lastPosted = measured;
				viewport = Math.min(Math.ceil(measured) + 32, 8000);
			}
		}

		expect(posted).toEqual([630]);
		expect(viewport).toBe(662);
	});
});
