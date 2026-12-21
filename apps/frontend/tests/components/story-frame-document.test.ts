import { EMPTY_STORY_STATE_SNAPSHOT } from '@nao/shared/story-app';
import { DEFAULT_STORY_THEME } from '@nao/shared/story-theme';
import { describe, expect, it } from 'vitest';
import { buildStoryFrameDocument } from '@/components/custom-story/story-frame-document';

const RUNTIME = { baseUrl: 'http://localhost:3000/story-runtime/', extension: '.js' as const };

describe('buildStoryFrameDocument', () => {
	it('preloads story-host, react, and only the runtime packages imported by the bundle', () => {
		const html = buildStoryFrameDocument({
			app: {
				kind: 'react',
				bundle: [
					'import { Block, useBlockData } from "@nao/story-kit";',
					'import { BarChart, Bar } from "recharts";',
					'import { jsx } from "react/jsx-runtime";',
				].join('\n'),
			},
			styles: [],
			theme: DEFAULT_STORY_THEME,
			state: EMPTY_STORY_STATE_SNAPSHOT,
			runtime: RUNTIME,
			channel: 'chan-1',
		});

		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/story-host.js" crossorigin>',
		);
		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/react.js" crossorigin>',
		);
		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/react-dom-client.js" crossorigin>',
		);
		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/story-kit.js" crossorigin>',
		);
		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/recharts.js" crossorigin>',
		);
		expect(html).toContain(
			'<link rel="modulepreload" href="http://localhost:3000/story-runtime/react-jsx-runtime.js" crossorigin>',
		);
		expect(html).not.toContain('modulepreload" href="http://localhost:3000/story-runtime/leaflet.js');
		expect(html).not.toContain('modulepreload" href="http://localhost:3000/story-runtime/lucide-react.js');
	});

	it('embeds initialQueries in the boot payload only when non-empty', () => {
		const withQueries = buildStoryFrameDocument({
			app: { kind: 'react', bundle: '' },
			styles: [],
			theme: DEFAULT_STORY_THEME,
			state: EMPTY_STORY_STATE_SNAPSHOT,
			runtime: RUNTIME,
			channel: 'chan-1',
			initialQueries: { query_1: { columns: ['n'], data: [{ n: 7 }] } },
		});
		const withoutQueries = buildStoryFrameDocument({
			app: { kind: 'react', bundle: '' },
			styles: [],
			theme: DEFAULT_STORY_THEME,
			state: EMPTY_STORY_STATE_SNAPSHOT,
			runtime: RUNTIME,
			channel: 'chan-1',
			initialQueries: {},
		});

		expect(withQueries).toContain('"initialQueries":{"query_1":{"columns":["n"],"data":[{"n":7}]}}');
		expect(withoutQueries).not.toContain('"initialQueries"');
	});
});
