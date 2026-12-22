import { isImageMediaType, MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_SIZE_MB } from '@nao/shared/attachments';
import type { Attachment, Message } from 'chat';

import * as imageQueries from '../queries/image.queries';
import type { UIMessagePart } from '../types/chat';
import { buildImageUrl } from './image';

export function getImageAttachments(message: Pick<Message, 'attachments'>): Attachment[] {
	return message.attachments.filter(
		(attachment) =>
			attachment.type === 'image' || (attachment.type === 'file' && attachment.mimeType?.startsWith('image/')),
	);
}

export async function encodeAttachmentAsBase64(attachment: Attachment): Promise<string> {
	if (attachment.data instanceof Buffer) {
		return attachment.data.toString('base64');
	}

	if (attachment.data instanceof Blob) {
		return Buffer.from(await attachment.data.arrayBuffer()).toString('base64');
	}

	if (attachment.fetchData) {
		return (await attachment.fetchData()).toString('base64');
	}

	throw new Error('Attachment data is unavailable');
}

export async function saveImageAttachmentParts(message: Pick<Message, 'attachments'>): Promise<UIMessagePart[]> {
	const imageAttachments = getImageAttachments(message);
	if (imageAttachments.length === 0) {
		return [];
	}
	if (imageAttachments.length > MAX_ATTACHMENTS_PER_MESSAGE) {
		throw new Error(`A message can include at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments`);
	}

	const savedImages = await imageQueries.saveImages(
		await Promise.all(imageAttachments.map((attachment) => encodeImageAttachment(attachment))),
	);

	return savedImages.map(({ id, mediaType }) => ({
		type: 'file' as const,
		mediaType,
		url: buildImageUrl(id),
	}));
}

async function encodeImageAttachment(attachment: Attachment): Promise<{ mediaType: string; data: string }> {
	const mediaType = attachment.mimeType?.toLowerCase();
	if (!mediaType || !isImageMediaType(mediaType)) {
		throw new Error(
			`Unsupported image format (${mediaType ?? 'unknown'}). Supported formats: PNG, JPEG, GIF, and WEBP.`,
		);
	}

	const data = await encodeAttachmentAsBase64(attachment);
	if (Buffer.byteLength(data, 'base64') > MAX_IMAGE_SIZE_MB * 1024 * 1024) {
		throw new Error(`Image exceeds the ${MAX_IMAGE_SIZE_MB} MB limit`);
	}

	return { mediaType, data };
}
