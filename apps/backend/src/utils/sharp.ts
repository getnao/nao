import type { Sharp, SharpInput } from 'sharp';

/** sharp is a native addon shipped next to the standalone binary, so it is loaded on first use. */
export async function loadImage(input: SharpInput): Promise<Sharp> {
	const { default: sharp } = await import('sharp');
	return sharp(input);
}
