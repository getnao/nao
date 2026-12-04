export const STORY_GUEST_COOKIE_PREFIX = 'nao_story_guest_';
export const STORY_GUEST_SESSION_TTL_SECONDS = 7 * 24 * 60 * 60;

export function storyGuestCookieName(guestId: string): string {
	return `${STORY_GUEST_COOKIE_PREFIX}${guestId}`;
}

export function isSecureStoryGuestCookie(authUrl: string): boolean {
	return authUrl.startsWith('https://');
}

export function serializeStoryGuestCookie(
	guestId: string,
	token: string,
	options: { maxAgeSeconds?: number; secure?: boolean } = {},
): string {
	const parts = [
		`${storyGuestCookieName(guestId)}=${token}`,
		'HttpOnly',
		'Path=/',
		'SameSite=Lax',
		`Max-Age=${options.maxAgeSeconds ?? STORY_GUEST_SESSION_TTL_SECONDS}`,
	];
	if (options.secure) {
		parts.push('Secure');
	}
	return parts.join('; ');
}

export function parseCookieHeader(header: string | undefined): Record<string, string> {
	const cookies: Record<string, string> = {};
	if (!header) {
		return cookies;
	}
	for (const part of header.split(';')) {
		const separator = part.indexOf('=');
		if (separator === -1) {
			continue;
		}
		cookies[part.slice(0, separator).trim()] = part.slice(separator + 1).trim();
	}
	return cookies;
}

export function readStoryGuestToken(cookies: Record<string, string>, guestId: string): string | undefined {
	return cookies[storyGuestCookieName(guestId)];
}
