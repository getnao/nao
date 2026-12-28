import crypto from 'node:crypto';

import { env } from '../env';

const SEPARATOR = '.';
const SIGNATURE_SCOPE = 'story-guest';

export const STORY_GUEST_SESSION_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const STORY_GUEST_CODE_TTL_MS = 10 * 60 * 1000;
export const STORY_GUEST_CODE_MAX_ATTEMPTS = 5;
export const STORY_GUEST_CODE_RESEND_AFTER_MS = 30 * 1000;

export interface StoryGuestTokenPayload {
	guestId: string;
	exp: number;
}

export function generateStoryGuestToken(guestId: string, now = Date.now()): string {
	const payload: StoryGuestTokenPayload = { guestId, exp: now + STORY_GUEST_SESSION_TTL_MS };
	const encodedPayload = Buffer.from(JSON.stringify(payload)).toString('base64url');
	return `${encodedPayload}${SEPARATOR}${sign(encodedPayload)}`;
}

export function verifyStoryGuestToken(token: string, guestId: string, now = Date.now()): boolean {
	const [encodedPayload, signature, ...rest] = token.split(SEPARATOR);
	if (!encodedPayload || !signature || rest.length > 0 || !isValidSignature(encodedPayload, signature)) {
		return false;
	}
	const payload = parsePayload(encodedPayload);
	return payload !== null && payload.guestId === guestId && payload.exp >= now;
}

export function hashStoryGuestCode(guestId: string, code: string): string {
	return crypto
		.createHmac('sha256', env.BETTER_AUTH_SECRET)
		.update(`${SIGNATURE_SCOPE}:${guestId}:${code}`)
		.digest('hex');
}

export function storyGuestCodesMatch(left: string, right: string): boolean {
	const expected = Buffer.from(left);
	const candidate = Buffer.from(right);
	return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

export function generateStoryGuestCode(): string {
	return String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
}

function sign(encodedPayload: string): string {
	return crypto
		.createHmac('sha256', env.BETTER_AUTH_SECRET)
		.update(`${SIGNATURE_SCOPE}:${encodedPayload}`)
		.digest('base64url');
}

function isValidSignature(encodedPayload: string, signature: string): boolean {
	const expected = Buffer.from(sign(encodedPayload));
	const candidate = Buffer.from(signature);
	return expected.length === candidate.length && crypto.timingSafeEqual(expected, candidate);
}

function parsePayload(encodedPayload: string): StoryGuestTokenPayload | null {
	try {
		const payload = JSON.parse(Buffer.from(encodedPayload, 'base64url').toString()) as StoryGuestTokenPayload;
		return typeof payload.guestId === 'string' && typeof payload.exp === 'number' ? payload : null;
	} catch {
		return null;
	}
}
