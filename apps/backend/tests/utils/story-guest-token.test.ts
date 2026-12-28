import { describe, expect, it } from 'vitest';

import {
	generateStoryGuestCode,
	generateStoryGuestToken,
	hashStoryGuestCode,
	storyGuestCodesMatch,
	verifyStoryGuestToken,
} from '../../src/utils/story-guest-token';

describe('story guest token', () => {
	it('accepts a token for the same guest before it expires', () => {
		const token = generateStoryGuestToken('guest-1', 1_000);
		expect(verifyStoryGuestToken(token, 'guest-1', 1_000)).toBe(true);
		expect(verifyStoryGuestToken(token, 'guest-2', 1_000)).toBe(false);
	});

	it('refuses an expired token', () => {
		const token = generateStoryGuestToken('guest-1', 1_000);
		expect(verifyStoryGuestToken(token, 'guest-1', 1_000 + 8 * 24 * 60 * 60 * 1000)).toBe(false);
	});

	it('hashes codes so the same digits are not interchangeable across guests', () => {
		const code = generateStoryGuestCode();
		expect(code).toMatch(/^\d{6}$/);
		expect(storyGuestCodesMatch(hashStoryGuestCode('a', code), hashStoryGuestCode('a', code))).toBe(true);
		expect(storyGuestCodesMatch(hashStoryGuestCode('a', code), hashStoryGuestCode('b', code))).toBe(false);
	});
});
