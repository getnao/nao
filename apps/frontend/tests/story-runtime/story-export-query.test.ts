import { storyQueryRequestKey } from '@nao/shared/story-query-inputs';
import { describe, expect, it } from 'vitest';

import type { StoryExportData } from '@nao/shared/story-app';
import type { StoryQueryInputs } from '@nao/shared/story-query-inputs';
import { readExportedQueryData } from '@/story-runtime/story-export-query';

const SAVED_ROWS = { columns: ['region'], data: [{ region: 'all' }] };
const FILTERED_ROWS = { columns: ['region'], data: [{ region: 'EU' }] };
const BY_REGION = { filters: { region: 'EU' } };
const BY_GRAIN = { params: { grain: 'month' } };

describe('exported story query data', () => {
	it.each<{ name: string; isPreview: boolean; inputs: StoryQueryInputs; saved: boolean; expected: unknown }>([
		{
			name: 'a download without filters',
			isPreview: false,
			inputs: {},
			saved: false,
			expected: SAVED_ROWS,
		},
		{
			name: 'a preview filter without saved rows',
			isPreview: true,
			inputs: BY_REGION,
			saved: false,
			expected: SAVED_ROWS,
		},
		{
			name: 'a preview parameter without saved rows',
			isPreview: true,
			inputs: BY_GRAIN,
			saved: false,
			expected: SAVED_ROWS,
		},
		{
			name: 'a preview filter with saved rows',
			isPreview: true,
			inputs: BY_REGION,
			saved: true,
			expected: FILTERED_ROWS,
		},
		{
			name: 'a download filter with saved rows',
			isPreview: false,
			inputs: BY_REGION,
			saved: true,
			expected: FILTERED_ROWS,
		},
	])('reads $name', async ({ isPreview, inputs, saved, expected }) => {
		const data = exportData(isPreview, saved ? { [storyQueryRequestKey('q1', inputs)]: FILTERED_ROWS } : {});

		await expect(readExportedQueryData(data, 'q1', inputs)).resolves.toEqual(expected);
	});

	it('refuses a download filter it holds no rows for, rather than showing unfiltered rows', async () => {
		await expect(readExportedQueryData(exportData(false, {}), 'q1', BY_REGION)).rejects.toThrow(
			'only holds the rows it was saved with',
		);
	});
});

function exportData(isPreview: boolean, requests: StoryExportData['requests']): StoryExportData {
	return { queries: { q1: SAVED_ROWS }, requests, isPreview, narratives: {} };
}
