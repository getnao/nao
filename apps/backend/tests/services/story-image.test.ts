import { eq } from 'drizzle-orm';
import sharp from 'sharp';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/queries/project.queries', () => ({ getAgentSettings: vi.fn() }));
vi.mock('../../src/queries/story.queries', () => ({ getStoryProjectId: vi.fn() }));
vi.mock('../../src/utils/safe-fetch', () => ({ safeFetchBytes: vi.fn() }));

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import * as projectQueries from '../../src/queries/project.queries';
import {
	copyStoryAttachments,
	readClassicStoryImages,
	readStoryImages,
	readStoryImagesShownByStory,
} from '../../src/services/story-image';
import * as safeFetchModule from '../../src/utils/safe-fetch';

const PNG_BYTES = Buffer.from('png');
const STORY = { id: 'story-1', projectId: 'project' };
const SHOWN_IMAGE_ID = '2f1c9b3e-0000-4000-8000-000000000001';
const OTHER_IMAGE_ID = '2f1c9b3e-0000-4000-8000-000000000002';

function allowSources(...readableSources: string[]): void {
	vi.mocked(projectQueries.getAgentSettings).mockResolvedValue({ readableSources });
}

/** Smooth colors with a little grain and an opaque alpha channel, which PNG stores far larger than JPEG. */
function photoLikePng(width: number, height: number): Promise<Buffer> {
	const pixels = Buffer.alloc(width * height * 4);
	let seed = 1;
	for (let index = 0; index < width * height; index++) {
		seed = (seed * 1103515245 + 12345) & 0x7fffffff;
		const grain = seed >> 27;
		const x = index % width;
		const y = Math.floor(index / width);
		pixels.set([(x / 10 + grain) & 255, (y / 5 + grain) & 255, ((x + y) / 20 + grain) & 255, 255], index * 4);
	}
	return sharp(pixels, { raw: { width, height, channels: 4 } })
		.png()
		.toBuffer();
}

function servesImage(contentType: string | undefined, url?: string): void {
	vi.mocked(safeFetchModule.safeFetchBytes).mockImplementation(async (src) => ({
		bytes: PNG_BYTES,
		contentType,
		url: url ?? src,
	}));
}

describe('readStoryImages', () => {
	beforeEach(() => {
		allowSources('https://cdn.acme.com/brand');
		servesImage('image/png');
	});

	it('returns an allowed https image as a data URL', async () => {
		const results = await readStoryImages(STORY, ['https://cdn.acme.com/brand/logo.png']);
		expect(results).toEqual({
			'https://cdn.acme.com/brand/logo.png': { dataUri: `data:image/png;base64,${PNG_BYTES.toString('base64')}` },
		});
	});

	it('falls back to the file extension when the host serves a generic media type', async () => {
		servesImage('application/octet-stream');
		const results = await readStoryImages(STORY, ['https://cdn.acme.com/brand/logo.webp']);
		expect(results['https://cdn.acme.com/brand/logo.webp']).toEqual({
			dataUri: expect.stringMatching(/^data:image\/webp;base64,/),
		});
	});

	it.each([
		[
			'a source outside the readable sources',
			'https://cdn.acme.com/finance/q3.png',
			undefined,
			'image/png',
			/cannot read this image source/,
		],
		[
			'a file that is not an image',
			'https://cdn.acme.com/brand/report.csv',
			undefined,
			'text/csv',
			/not a supported image/,
		],
	])('refuses %s', async (_case, src, redirectedUrl, contentType, message) => {
		servesImage(contentType, redirectedUrl);
		const result = (await readStoryImages(STORY, [src]))[src];
		expect(result).toEqual({ error: expect.stringMatching(message) });
	});

	it('shrinks a large opaque photo to a JPEG no wider than a page shows', async () => {
		const photo = await photoLikePng(2200, 800);
		vi.mocked(safeFetchModule.safeFetchBytes).mockResolvedValue({
			bytes: photo,
			contentType: 'image/png',
			url: 'https://cdn.acme.com/brand/photo.png',
		});

		const result = (await readStoryImages(STORY, ['https://cdn.acme.com/brand/photo.png']))[
			'https://cdn.acme.com/brand/photo.png'
		];

		const [, mediaType, data] = /^data:([^;]+);base64,(.*)$/.exec('dataUri' in result ? result.dataUri : '')!;
		const shrunk = Buffer.from(data, 'base64');
		expect(mediaType).toBe('image/jpeg');
		expect(shrunk.length).toBeLessThan(photo.length / 4);
		expect((await sharp(shrunk).metadata()).width).toBe(2000);
	});

	it('keeps a large animation as it is, since resizing would keep only its first frame', async () => {
		const frame = await photoLikePng(2200, 800);
		const otherFrame = await sharp(frame).negate({ alpha: false }).png().toBuffer();
		const animation = await sharp([frame, otherFrame], { join: { animated: true } })
			.webp({ lossless: true })
			.toBuffer();
		vi.mocked(safeFetchModule.safeFetchBytes).mockResolvedValue({
			bytes: animation,
			contentType: 'image/webp',
			url: 'https://cdn.acme.com/brand/loop.webp',
		});

		const result = (await readStoryImages(STORY, ['https://cdn.acme.com/brand/loop.webp']))[
			'https://cdn.acme.com/brand/loop.webp'
		];

		expect(animation.length).toBeGreaterThan(512 * 1024);
		expect(result).toEqual({ dataUri: `data:image/webp;base64,${animation.toString('base64')}` });
	});

	it('stops reading once the request has loaded its budget of large images', async () => {
		const largeImage = Buffer.alloc(4 * 1024 * 1024);
		vi.mocked(safeFetchModule.safeFetchBytes)
			.mockClear()
			.mockImplementation(async (src) => ({
				bytes: largeImage,
				contentType: 'image/png',
				url: src,
			}));
		const sources = Array.from({ length: 9 }, (_, index) => `https://cdn.acme.com/brand/${index}.png`);
		const results = await readStoryImages(STORY, sources);
		expect(safeFetchModule.safeFetchBytes).toHaveBeenCalledTimes(6);
		expect(results[sources[8]]).toEqual({ error: expect.stringContaining('Too many large images') });
	});
});

describe('readClassicStoryImages', () => {
	beforeEach(() => {
		allowSources('https://cdn.acme.com/brand');
		servesImage('image/png');
		vi.mocked(safeFetchModule.safeFetchBytes).mockClear();
	});

	it('reads only the images the story shows, for every parameter option, not other files of a readable source', async () => {
		const code = [
			`<parameter id="metric" options='["revenue","margin"]' />`,
			'![Logo](https://cdn.acme.com/brand/logo.png)',
			'![Chart](https://cdn.acme.com/brand/{{ params.metric }}.png)',
		].join('\n\n');
		const shown = ['logo', 'revenue', 'margin'].map((name) => `https://cdn.acme.com/brand/${name}.png`);
		const hidden = 'https://cdn.acme.com/brand/payroll.png';

		const results = await readClassicStoryImages({ ...STORY, code }, [...shown, hidden]);

		expect(results).toEqual({
			...Object.fromEntries(
				shown.map((src) => [src, { dataUri: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }]),
			),
			[hidden]: { error: expect.stringContaining('does not show this image') },
		});
		expect(safeFetchModule.safeFetchBytes).toHaveBeenCalledTimes(3);
	});
});

describe('readStoryImagesShownByStory', () => {
	beforeEach(() => {
		allowSources('https://cdn.acme.com/brand');
		servesImage('image/png');
		vi.mocked(safeFetchModule.safeFetchBytes).mockClear();
	});

	const app = {
		kind: 'react' as const,
		bundle: '<Image src={row.photo} /><Image src="https://cdn.acme.com/brand/logo.png" />',
	};

	it('reads the images the story code and its rows show, and refuses any other readable image', async () => {
		const story = {
			...STORY,
			app,
			loadQueries: async () => ({
				q_team: { columns: ['photo'], data: [{ photo: 'https://cdn.acme.com/brand/ada.png' }] },
			}),
		};
		const results = await readStoryImagesShownByStory(story, [
			'https://cdn.acme.com/brand/logo.png',
			'https://cdn.acme.com/brand/ada.png',
			'https://cdn.acme.com/brand/secret.png',
		]);

		expect(results['https://cdn.acme.com/brand/logo.png']).toHaveProperty('dataUri');
		expect(results['https://cdn.acme.com/brand/ada.png']).toHaveProperty('dataUri');
		expect(results['https://cdn.acme.com/brand/secret.png']).toEqual({
			error: expect.stringContaining('does not show'),
		});
		expect(safeFetchModule.safeFetchBytes).toHaveBeenCalledTimes(2);
	});

	it('does not run the queries when the code names every image asked for', async () => {
		const loadQueries = vi.fn(async () => ({}));

		await readStoryImagesShownByStory({ ...STORY, app, loadQueries }, ['https://cdn.acme.com/brand/logo.png']);

		expect(loadQueries).not.toHaveBeenCalled();
	});
});

describe('attached images', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: 'user-1', name: 'User', email: 'user@example.com' });
		await db.insert(s.project).values({ id: 'project', name: 'Project', type: 'local', path: '/tmp/project' });
		await db.insert(s.chat).values({ id: 'chat-1', projectId: 'project', userId: 'user-1', title: 'Chat' });
		await db.insert(s.story).values([
			{ id: 'story-1', chatId: 'chat-1', slug: 'revenue', title: 'Revenue', format: 'custom' },
			{ id: 'story-2', chatId: 'chat-1', slug: 'costs', title: 'Costs', format: 'custom' },
			{ id: 'story-copy', chatId: 'chat-1', slug: 'revenue-copy', title: 'Copy', format: 'custom' },
		]);
		await db.insert(s.messageImage).values([
			{ id: SHOWN_IMAGE_ID, data: PNG_BYTES.toString('base64'), mediaType: 'image/png' },
			{ id: OTHER_IMAGE_ID, data: PNG_BYTES.toString('base64'), mediaType: 'image/png' },
		]);
		await db.insert(s.storyImage).values([
			{ storyId: 'story-1', imageId: SHOWN_IMAGE_ID },
			{ storyId: 'story-1', imageId: OTHER_IMAGE_ID },
		]);
		allowSources();
	});

	it.each([
		['the story it was added to', 'story-1', true],
		['another story of the project', 'story-2', false],
	])('reads an attached image only through %s', async (_case, storyId, isShown) => {
		const src = `attachment://${SHOWN_IMAGE_ID}`;
		const result = (await readStoryImages({ id: storyId, projectId: 'project' }, [src]))[src];
		expect(result).toEqual(
			isShown
				? { dataUri: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }
				: { error: expect.stringContaining('not part of this story') },
		);
	});

	it.each([
		['the story it was added to', 'story-1', true],
		['another story of the project', 'story-2', false],
	])(
		'lets an outside viewer read an attached image the code shows only through %s',
		async (_case, storyId, isShown) => {
			const src = `attachment://${SHOWN_IMAGE_ID}`;
			const app = { kind: 'react' as const, bundle: `<Image src="${src}" />` };
			const loadQueries = vi.fn(async () => ({}));

			const results = await readStoryImagesShownByStory({ id: storyId, projectId: 'project', app, loadQueries }, [
				src,
			]);

			expect(results[src]).toEqual(
				isShown
					? { dataUri: `data:image/png;base64,${PNG_BYTES.toString('base64')}` }
					: { error: expect.stringContaining('not part of this story') },
			);
			expect(loadQueries).not.toHaveBeenCalled();
		},
	);

	it('gives a copy only the attached images of the files it copies', async () => {
		await copyStoryAttachments('story-1', 'story-copy', [`<Image src="attachment://${SHOWN_IMAGE_ID}" />`]);

		const copied = await db
			.select({ imageId: s.storyImage.imageId })
			.from(s.storyImage)
			.where(eq(s.storyImage.storyId, 'story-copy'));
		expect(copied).toEqual([{ imageId: SHOWN_IMAGE_ID }]);
	});
});
