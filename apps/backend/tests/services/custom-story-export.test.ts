import { beforeEach, describe, expect, it, vi } from 'vitest';

import { buildCustomStoryDocumentByStoryId } from '../../src/services/custom-story-export';

const mocks = vi.hoisted(() => ({
	getStoryProjectId: vi.fn(),
	getDisplaySettings: vi.fn(),
}));

vi.mock('../../src/queries/story.queries', () => ({ getStoryProjectId: mocks.getStoryProjectId }));
vi.mock('../../src/queries/project.queries', () => ({ getDisplaySettings: mocks.getDisplaySettings }));
vi.mock('../../src/services/custom-story', () => ({
	getLatestCustomStoryVersionByStoryId: vi.fn(),
	getStoredCustomStoryNarrativesByStoryId: vi.fn(async () => ({})),
}));
vi.mock('../../src/services/custom-story-state', () => ({
	getUnattendedCustomStoryStateByStoryId: vi.fn(async () => undefined),
}));
vi.mock('../../src/services/chart-plugin', () => ({ readStoryChartPluginSources: vi.fn(async () => ({})) }));
vi.mock('../../src/services/story-map-boundary', () => ({ readStoryMapBoundaries: vi.fn(async () => ({})) }));
vi.mock('../../src/services/story-image', () => ({ readStoryImagesForExport: vi.fn(async () => ({})) }));
vi.mock('../../src/utils/story-standalone-runtime', () => ({
	loadStandaloneStoryRuntime: vi.fn(async () => 'runtime'),
}));
vi.mock('../../src/utils/story-snapshot', () => ({ renderStoryPdf: vi.fn() }));
vi.mock('../../src/utils/story-headless-page', () => ({ themeFontStylesheets: vi.fn(() => []) }));
vi.mock('../../src/utils/story-download', () => ({ formatDownloadFilename: vi.fn(() => 'story.pdf') }));

const VERSION = {
	storyId: 'story-1',
	title: 'Story',
	app: { kind: 'react', bundle: 'export default 1' },
	styles: [],
	queryIds: [],
	mapBoundaryKeys: [],
	theme: null,
} as unknown as Parameters<typeof buildCustomStoryDocumentByStoryId>[1];

function readBootNumberLocale(html: string): string | undefined {
	const payload = /<script type="application\/json" id="nao-story-export">(.*?)<\/script>/s.exec(html)?.[1];
	return JSON.parse(payload ?? '{}').boot.numberLocale;
}

describe('buildCustomStoryDocumentByStoryId number locale', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it('embeds the number locale of the story project in the exported document', async () => {
		mocks.getStoryProjectId.mockResolvedValue('project-1');
		mocks.getDisplaySettings.mockResolvedValue({ numberFormat: { locale: 'fr-FR' } });

		const html = await buildCustomStoryDocumentByStoryId('story-1', VERSION, {}, 'light');

		expect(mocks.getDisplaySettings).toHaveBeenCalledWith('project-1');
		expect(readBootNumberLocale(html)).toBe('fr-FR');
	});

	it('leaves the locale out when the story has no project', async () => {
		mocks.getStoryProjectId.mockResolvedValue(null);

		const html = await buildCustomStoryDocumentByStoryId('story-1', VERSION, {}, 'light');

		expect(mocks.getDisplaySettings).not.toHaveBeenCalled();
		expect(readBootNumberLocale(html)).toBeUndefined();
	});
});
