import { describe, expect, it } from 'vitest';

import { toStorySlug } from '../src/tools/story';

describe('toStorySlug', () => {
	it.each([
		{ title: 'Weekly trips: Q3 / 2026', slug: 'weekly-trips-q3-2026' },
		{ title: '  Revenue  ', slug: 'revenue' },
	])('turns "$title" into $slug', ({ title, slug }) => {
		expect(toStorySlug(title)).toBe(slug);
	});

	it('names a title without latin letters or digits the same way every time, apart from other titles', () => {
		expect(toStorySlug('売上')).toMatch(/^untitled-[a-z0-9]+$/);
		expect(toStorySlug('売上')).toBe(toStorySlug('売上'));
		expect(toStorySlug('売上')).not.toBe(toStorySlug('利益'));
	});
});
