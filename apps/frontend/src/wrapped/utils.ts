import { createLocalStorage } from '@/lib/local-storage';

export const WRAPPED_YEAR = 2026;

export const WRAPPED_ASSETS = '/wrapped-deck/assets';

/** The deck's videos are nao violet: this filter turns them to the brand color, as the deck itself does. */
export function wrappedMediaFilter(brandColor: string | null): string | undefined {
	const hue = brandColor ? hexToHue(brandColor) : null;
	if (hue === null) {
		return undefined;
	}
	return `hue-rotate(${Math.round(hue - NAO_VIOLET_HUE)}deg)`;
}

const NAO_VIOLET_HUE = 251;

function hexToHue(hex: string): number | null {
	const match = /^#?([0-9a-f]{6})$/i.exec(hex.trim());
	if (!match) {
		return null;
	}
	const value = parseInt(match[1], 16);
	const [r, g, b] = [(value >> 16) & 255, (value >> 8) & 255, value & 255].map((channel) => channel / 255);
	const max = Math.max(r, g, b);
	const delta = max - Math.min(r, g, b);
	if (delta === 0) {
		return 0;
	}
	const hue = max === r ? ((g - b) / delta) % 6 : max === g ? (b - r) / delta + 2 : (r - g) / delta + 4;
	return (hue * 60 + 360) % 360;
}

/** Set once the member opened their Wrapped or dismissed the dialog that invites them to. */
export const wrappedNudgeSeenStorage = createLocalStorage<boolean>(`wrapped-nudge-seen-${WRAPPED_YEAR}`, false);
