import { describe, expect, it } from 'vitest';

import { buildCustomStoryToolResult } from '../../src/mcp/embed/embed-tool-result';

describe('buildCustomStoryToolResult', () => {
	const result = buildCustomStoryToolResult({
		id: 'story-1',
		title: 'Revenue Simulator',
		url: 'http://localhost:3000/stories/story-1',
		chatUrl: 'http://localhost:3000/chat-1',
	});

	it('returns the nao link without an embed', () => {
		expect(result.structuredContent).toEqual({
			id: 'story-1',
			title: 'Revenue Simulator',
			url: 'http://localhost:3000/stories/story-1',
			chatUrl: 'http://localhost:3000/chat-1',
			format: 'custom',
		});
		expect(result.structuredContent).not.toHaveProperty('embedUrl');
		expect(result.structuredContent).not.toHaveProperty('sandboxStoryHtml');
	});

	it('gives the client a markdown link to share', () => {
		const texts = result.content.map((block) => (block.type === 'text' ? block.text : ''));
		expect(texts).toContain('**Revenue Simulator**\n\n[Open in nao](http://localhost:3000/stories/story-1)');
	});

	it('tells the client a dry run built without saving', () => {
		const dryRun = buildCustomStoryToolResult({ title: 'Preview', dryRun: true });
		const texts = dryRun.content.map((block) => (block.type === 'text' ? block.text : ''));

		expect(dryRun.structuredContent).toMatchObject({ title: 'Preview', format: 'custom', dryRun: true });
		expect(texts.some((text) => text.includes('Nothing was saved'))).toBe(true);
		expect(texts.some((text) => text.includes('Call `create_story` without `dry_run` to publish'))).toBe(true);
	});

	it('lists queryId warnings on a published custom story', () => {
		const warned = buildCustomStoryToolResult({
			id: 'story-1',
			title: 'Revenue Simulator',
			url: 'http://localhost:3000/stories/story-1',
			chatUrl: null,
			queryIdWarnings: ['app.jsx: <BarChart> has no queryId.'],
		});
		const texts = warned.content.map((block) => (block.type === 'text' ? block.text : ''));

		expect(texts.some((text) => text.includes('Visuals not tied to a queryId'))).toBe(true);
		expect(texts.some((text) => text.includes('app.jsx: <BarChart> has no queryId.'))).toBe(true);
	});
});
