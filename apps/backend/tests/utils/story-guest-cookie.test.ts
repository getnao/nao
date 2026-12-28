import { describe, expect, it } from 'vitest';

import { isSecureStoryGuestCookie, serializeStoryGuestCookie } from '../../src/utils/story-guest-cookie';

describe('story guest cookie', () => {
	it('marks the cookie Secure only for https auth URLs', () => {
		expect(isSecureStoryGuestCookie('https://app.getnao.io')).toBe(true);
		expect(isSecureStoryGuestCookie('http://localhost:5005')).toBe(false);
	});

	it('writes HttpOnly SameSite cookies, with Secure when asked', () => {
		expect(serializeStoryGuestCookie('guest-1', 'token')).toContain('HttpOnly');
		expect(serializeStoryGuestCookie('guest-1', 'token')).toContain('SameSite=Lax');
		expect(serializeStoryGuestCookie('guest-1', 'token')).not.toContain('Secure');
		expect(serializeStoryGuestCookie('guest-1', 'token', { secure: true })).toContain('Secure');
	});
});
