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

	it('keeps the exported body structure and ignores viewport-sized page heights', () => {
		const html = '<html><body class="story"><div id="root">content</div></body></html>';
		const result = withMcpPreviewHeightReporting(html);

		expect(result).toContain('<body class="story"><div id="root">content</div>');
		expect(result).not.toContain('nao-mcp-story-measure');
		expect(result).toContain('#root{min-height:0 !important}');
		expect(result).toContain('function nodeHeight');
		expect(result).toContain('if (h < 80) return');
		expect(result).not.toContain('e.scrollHeight');
		expect(result).not.toContain('b.scrollHeight');
		expect(result).not.toContain("addEventListener('resize'");
		expect(result).not.toContain('observe(document.documentElement)');
		expect(result).not.toContain('observe(document.body)');
	});
});
