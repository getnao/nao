import { describe, expect, it, vi } from 'vitest';

import { createTestQueryClient } from '../helpers/query-client';
import { invalidateStoryTitleCaches } from '@/lib/stories-cache';

vi.mock('@/main', () => {
	const router = (name: string) =>
		new Proxy({}, { get: (_, procedure) => ({ queryKey: () => [[name, String(procedure)]] }) });
	return { trpc: new Proxy({}, { get: (_, name) => router(String(name)) }) };
});

describe('invalidateStoryTitleCaches', () => {
	it.each([
		['the header of a story made in a chat', ['story', 'getLatest']],
		['the header of a custom story made in a chat', ['story', 'getCustomVersion']],
		['the header of a standalone story', ['story', 'getStandalone']],
		['the header of a standalone custom story', ['standaloneCustomStory', 'getVersion']],
		['the stories list', ['story', 'listAll']],
	])('refreshes %s', (_, path) => {
		const queryClient = createTestQueryClient();
		queryClient.setQueryData([path], { title: 'Revenue' });

		invalidateStoryTitleCaches(queryClient);

		expect(queryClient.getQueryState([path])?.isInvalidated).toBe(true);
	});
});
