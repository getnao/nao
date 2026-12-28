const BASE64_DATA_URL_PATTERN = /^data:([^;,]+);base64,(.*)$/s;

export const buildImageDataUrl = (mediaType: string, base64Data: string): string =>
	`data:${mediaType};base64,${base64Data}`;

export const parseImageDataUrl = (dataUrl: string): { mediaType: string; data: Buffer } | null => {
	const match = BASE64_DATA_URL_PATTERN.exec(dataUrl);
	return match ? { mediaType: match[1], data: Buffer.from(match[2], 'base64') } : null;
};
