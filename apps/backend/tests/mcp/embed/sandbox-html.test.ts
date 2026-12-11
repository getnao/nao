import '../../../src/env';

import { runInNewContext } from 'node:vm';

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
		expect(result).toContain('if (h < 80) return');
		expect(result).not.toContain('e.scrollHeight');
		expect(result).not.toContain('b.scrollHeight');
		expect(result).not.toContain("addEventListener('resize'");
		expect(result).not.toContain('observe(document.documentElement)');
		expect(result).not.toContain('observe(document.body)');
	});

	it.each([
		['stacked sections', [section(0, 300), section(300, 400)], 706],
		[
			'stacked sections inside a viewport-sized wrapper',
			[section(0, 900, [section(0, 200), section(200, 250)])],
			456,
		],
	])('reports the bottom of %s', (_case, rootChildren, expectedHeight) => {
		expect(runHeightScript(rootChildren)).toBe(expectedHeight);
	});
});

interface FakeSection {
	nodeType: number;
	tagName: string;
	scrollHeight: number;
	offsetHeight: number;
	children: FakeSection[];
	getBoundingClientRect: () => { top: number };
}

function section(top: number, height: number, children: FakeSection[] = []): FakeSection {
	return {
		nodeType: 1,
		tagName: 'DIV',
		scrollHeight: height,
		offsetHeight: height,
		children,
		getBoundingClientRect: () => ({ top }),
	};
}

function runHeightScript(rootChildren: FakeSection[]): number | undefined {
	const script = withMcpPreviewHeightReporting('').match(/<script>([\s\S]*)<\/script>/)?.[1] ?? '';
	const root = { children: rootChildren };
	const postMessage = vi.fn();
	runInNewContext(script, {
		document: {
			head: { appendChild: () => undefined },
			createElement: () => ({ setAttribute: () => undefined }),
			getElementById: () => root,
			body: root,
		},
		window: { innerHeight: 900, scrollY: 0, addEventListener: () => undefined },
		parent: { postMessage },
		requestAnimationFrame: () => undefined,
		setTimeout: () => undefined,
	});
	return postMessage.mock.calls.at(-1)?.[0]?.height;
}
