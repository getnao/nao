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
});
