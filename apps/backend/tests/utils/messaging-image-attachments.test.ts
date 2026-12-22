import '../../src/env';

import { MAX_ATTACHMENTS_PER_MESSAGE, MAX_IMAGE_SIZE_MB } from '@nao/shared/attachments';
import { type Attachment, Message, parseMarkdown } from 'chat';
import { afterAll, describe, expect, it, vi } from 'vitest';

import { db } from '../../src/db/db';
import { getImageById } from '../../src/queries/image.queries';
import { encodeAttachmentAsBase64, saveImageAttachmentParts } from '../../src/utils/messaging-image-attachments';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PNG_BYTES = Buffer.from(
	'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
	'base64',
);

afterAll(() => {
	db.$client.close();
});

describe('saveImageAttachmentParts', () => {
	it('returns no parts when the message has no images', async () => {
		await expect(saveImageAttachmentParts(createMessage([]))).resolves.toEqual([]);
	});

	it('saves a fetched PNG and returns a file part the agent can inline', async () => {
		const parts = await saveImageAttachmentParts(
			createMessage([
				{
					type: 'image',
					mimeType: 'image/png',
					fetchData: async () => PNG_BYTES,
				},
			]),
		);

		expect(parts).toHaveLength(1);
		expect(parts[0]).toMatchObject({ type: 'file', mediaType: 'image/png' });
		const imageId = parts[0]?.type === 'file' ? parts[0].url.slice('/i/'.length) : '';
		await expect(getImageById(imageId)).resolves.toEqual({
			data: PNG_BYTES.toString('base64'),
			mediaType: 'image/png',
		});
	});

	it('ignores non-image files', async () => {
		await expect(
			saveImageAttachmentParts(
				createMessage([
					{
						type: 'file',
						mimeType: 'text/csv',
						data: Buffer.from('id,name\n1,Ada\n'),
					},
				]),
			),
		).resolves.toEqual([]);
	});

	it.each(['image/svg+xml', undefined])('rejects an unsupported image type (%s)', async (mimeType) => {
		await expect(
			saveImageAttachmentParts(
				createMessage([
					{
						type: 'image',
						mimeType,
						data: PNG_BYTES,
					},
				]),
			),
		).rejects.toThrow('Unsupported image format');
	});

	it('rejects a message with more images than the web chat allows', async () => {
		const attachments = Array.from({ length: MAX_ATTACHMENTS_PER_MESSAGE + 1 }, () => ({
			type: 'image' as const,
			mimeType: 'image/png',
			data: PNG_BYTES,
		}));

		await expect(saveImageAttachmentParts(createMessage(attachments))).rejects.toThrow(
			`A message can include at most ${MAX_ATTACHMENTS_PER_MESSAGE} attachments`,
		);
	});

	it.each([true, false])('rejects an image over the size limit (size reported: %s)', async (sizeReported) => {
		const size = MAX_IMAGE_SIZE_MB * 1024 * 1024 + 1;
		const fetchData = vi.fn(async () => Buffer.alloc(size));
		await expect(
			saveImageAttachmentParts(
				createMessage([
					{
						type: 'image',
						mimeType: 'image/png',
						size: sizeReported ? size : undefined,
						fetchData,
					},
				]),
			),
		).rejects.toThrow(`Image exceeds the ${MAX_IMAGE_SIZE_MB} MB limit`);
		expect(fetchData).toHaveBeenCalledTimes(sizeReported ? 0 : 1);
	});
});

describe('encodeAttachmentAsBase64', () => {
	it('reads buffer, blob, and fetchData attachments', async () => {
		const encoded = PNG_BYTES.toString('base64');

		await expect(encodeAttachmentAsBase64({ type: 'image', data: PNG_BYTES })).resolves.toBe(encoded);
		await expect(encodeAttachmentAsBase64({ type: 'image', data: new Blob([PNG_BYTES]) })).resolves.toBe(encoded);
		await expect(encodeAttachmentAsBase64({ type: 'image', fetchData: async () => PNG_BYTES })).resolves.toBe(
			encoded,
		);
	});

	it('throws when the attachment has no readable data', async () => {
		await expect(encodeAttachmentAsBase64({ type: 'image' })).rejects.toThrow('Attachment data is unavailable');
	});
});

function createMessage(attachments: Attachment[]): Message {
	return new Message({
		id: 'msg-1',
		threadId: 'thread-1',
		text: 'what is in this image?',
		formatted: parseMarkdown('what is in this image?'),
		raw: {},
		author: {
			userId: 'U1',
			userName: 'alice',
			fullName: 'Alice',
			isBot: false,
			isMe: false,
		},
		metadata: { dateSent: new Date(), edited: false },
		attachments,
	});
}
