import { STORY_OFFLINE_QUERY_MESSAGE } from '@nao/shared/story-app';
import { describe, expect, it, vi } from 'vitest';

import { checkCustomStoryRender } from '../../src/services/story-errors';

vi.mock('../../src/services/custom-story', () => ({
	getLatestCustomStoryVersionByStoryId: async () => ({ theme: null }),
}));
vi.mock('../../src/services/custom-story-export', () => ({
	buildCustomStoryDocumentByStoryId: async () => '<html></html>',
}));
vi.mock('../../src/utils/story-screenshot', () => ({
	renderStoryScreenshot: async () => ({
		ready: true,
		blank: false,
		runtimeErrors: [STORY_OFFLINE_QUERY_MESSAGE, "Cannot read properties of undefined (reading 'toFixed')"],
		blockErrors: [`${STORY_OFFLINE_QUERY_MESSAGE} Retry`, 'Query q1 is not part of this export. Retry'],
		image: Buffer.alloc(0),
	}),
}));

describe('checkCustomStoryRender', () => {
	it('reports story errors but not the requests an offline render cannot run', async () => {
		await expect(checkCustomStoryRender('story-1', {})).resolves.toEqual([
			"Runtime error: Cannot read properties of undefined (reading 'toFixed')",
			'Data block error: Query q1 is not part of this export. Retry',
		]);
	});
});
