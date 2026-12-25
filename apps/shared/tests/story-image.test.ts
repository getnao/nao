import { describe, expect, it, vi } from 'vitest';

import { isReadableSource } from '../src/readable-source';
import {
	findClassicStoryImageSources,
	findMarkdownImageSources,
	findStoryAttachmentIds,
	findStoryImageSources,
	isHostReadStoryImage,
	isStoryImageFilledFromRows,
	isStoryImageTemplateBlocked,
	MAX_STORY_EXPORT_IMAGE_BYTES,
	readEmbeddableStoryImages,
	storyAttachmentId,
	type StoryImageResult,
} from '../src/story-image';

const READABLE = ['https://cdn.acme.com/brand', 'gs://acme-assets/marketing/', 's3://acme-products'];
const IMAGE_ID = '2f1c9b3e-0000-4000-8000-000000000000';
const OTHER_IMAGE_ID = '2f1c9b3e-0000-4000-8000-000000000001';

describe('story attachments', () => {
	it('finds each attached image the code shows once, ignoring links the story cannot read', () => {
		const code = [
			`jsx(Image, { src: "attachment://${IMAGE_ID}" })`,
			`await nao.image('attachment://${IMAGE_ID}')`,
			'jsx(Image, { src: "attachment://logo.png" })',
			'jsx(Image, { src: "attachment://2f1c9b3e-0000-4000-8000-000000000001.png" })',
		];
		expect(findStoryAttachmentIds(code)).toEqual([IMAGE_ID]);
	});

	it('finds the attached images a classic story shows in markdown, not the ones it only links to', () => {
		const code = `![Logo](attachment://${IMAGE_ID} "Our logo")\n\n[See it](attachment://${OTHER_IMAGE_ID})`;
		expect(findStoryAttachmentIds([code])).toEqual([IMAGE_ID]);
	});

	it('finds the attached image of every option a classic story parameter can pick', () => {
		const code = `<parameter id="photo" options='["${IMAGE_ID}","${OTHER_IMAGE_ID}"]' />\n\n![Photo](attachment://{{ params.photo }})`;
		expect(findStoryAttachmentIds([code])).toEqual([IMAGE_ID, OTHER_IMAGE_ID]);
	});

	it('keeps the dollar signs of a parameter option in the image link', () => {
		const code = `<parameter id="photo" options='["a$&b.png"]' />\n\n![Photo](https://cdn.acme.com/brand/{{ params.photo }})`;
		expect(findClassicStoryImageSources(code)).toEqual(['https://cdn.acme.com/brand/a$&b.png']);
	});

	it.each([
		[`attachment://${IMAGE_ID}`, IMAGE_ID],
		[`attachment://${IMAGE_ID}.png`, null],
		[` attachment://${IMAGE_ID}`, null],
		['https://cdn.acme.com/brand/logo.png', null],
	])('reads the image id of %j', (src, expected) => {
		expect(storyAttachmentId(src)).toBe(expected);
	});
});

describe('findMarkdownImageSources', () => {
	it.each([
		['![Hero](gs://acme-assets/marketing/hero.png)', ['gs://acme-assets/marketing/hero.png']],
		[
			'![Team](<gs://acme-assets/marketing/Team photo (2).jpg> "The team")',
			['gs://acme-assets/marketing/Team photo (2).jpg'],
		],
		[`![](attachment://${IMAGE_ID})\n![](attachment://${IMAGE_ID})`, [`attachment://${IMAGE_ID}`]],
		['[Docs](https://docs.acme.com) and gs://acme-assets/marketing/hero.png', []],
		[`![Logo][logo]\n\n[logo]: attachment://${IMAGE_ID}`, [`attachment://${IMAGE_ID}`]],
		['![Chart](https://cdn.acme.com/brand/chart_(v2).png)', ['https://cdn.acme.com/brand/chart_(v2).png']],
		['`![a](gs://acme-assets/a.png)`\n\n```\n![b](gs://acme-assets/b.png)\n```', []],
		['<grid cols="2">\nOur team\n![Team](gs://acme-assets/team.png)\n</grid>', ['gs://acme-assets/team.png']],
		[
			'<tab title="Team">\n![Team](gs://acme-assets/team.png)\n</tab>\n<tab title="Office">\n![Office](gs://acme-assets/office.png)\n</tab>',
			['gs://acme-assets/team.png', 'gs://acme-assets/office.png'],
		],
	])('%s', (code, expected) => {
		expect(findMarkdownImageSources(code)).toEqual(expected);
	});
});

describe('isHostReadStoryImage', () => {
	it.each([
		[`attachment://${IMAGE_ID}`, true],
		['gs://acme-assets/marketing/hero.png', true],
		['https://cdn.acme.com/brand/logo.png', true],
		['HTTP://cdn.acme.com/brand/logo.png', true],
		['data:image/png;base64,iVBORw0KGgo=', false],
		['logo.png', false],
	])('%s', (src, expected) => {
		expect(isHostReadStoryImage(src)).toBe(expected);
	});
});

describe('findStoryImageSources', () => {
	it('finds image links in the code and the query rows, keeping links with spaces or brackets whole', () => {
		const code = [
			'jsx(Image, { src: "gs://acme-assets/marketing/hero.png" })',
			'jsx(Image, { src: "gs://acme-assets/marketing/Team photo (2).jpg" })',
			'jsx(Image, { src: "https://cdn.acme.com/brand/photo(1).png" })',
			'jsx(Image, { src: `gs://acme-assets/marketing/${row.key}.png` })',
		];
		const queries = {
			products: {
				columns: ['image'],
				data: [
					{ image: 's3://acme-products/sku/42.webp', id: 1n },
					{ image: 's3://acme-products/logos/Acme Corp (1).png', id: 2n },
					{ image: 'https://cdn.acme.com/brand/logo(dark).png', id: 3n },
					{ image: `https://cdn.acme.com/brand/${'a'.repeat(2048)}.png`, id: 4n },
				],
			},
		};
		expect(findStoryImageSources(code, queries)).toEqual([
			'gs://acme-assets/marketing/hero.png',
			'gs://acme-assets/marketing/Team photo (2).jpg',
			'https://cdn.acme.com/brand/photo(1).png',
			's3://acme-products/sku/42.webp',
			's3://acme-products/logos/Acme Corp (1).png',
			'https://cdn.acme.com/brand/logo(dark).png',
		]);
	});

	it('fills template links from the columns of each row, and skips expressions it cannot read', () => {
		const code = [
			'jsx(Image, { src: `gs://acme-assets/marketing/${row.region}/${row.key}.png` })',
			'jsx(Image, { src: `https://cdn.acme.com/brand/${item?.id}.webp` })',
			'jsx(Image, { src: `gs://acme-assets/marketing/${encodeURIComponent(row.key)}.png` })',
		];
		const queries = {
			products: {
				columns: ['region', 'key', 'id'],
				data: [
					{ region: 'emea', key: 'hero', id: 42 },
					{ key: 'logo', id: 7n },
				],
			},
		};
		expect(findStoryImageSources(code, queries)).toEqual([
			'gs://acme-assets/marketing/emea/hero.png',
			'https://cdn.acme.com/brand/42.webp',
			'https://cdn.acme.com/brand/7.webp',
		]);
	});

	it.each([
		['<Table query="sites" />', []],
		['import { Image as Logo } from "nao"; <Logo src={row.logo} />', ['s3://acme-products/logo.png']],
		['<Kit.Image src={row.logo} />', ['s3://acme-products/logo.png']],
	])('reads query rows only when the code shows images: %s', (code, expected) => {
		const queries = { sites: { columns: ['logo'], data: [{ logo: 's3://acme-products/logo.png' }] } };
		expect(findStoryImageSources([code], queries)).toEqual(expected);
	});

	it('keeps only the wanted links, so unrelated ones do not use up the candidate limit', () => {
		const links = Array.from({ length: 300 }, (_, index) => `https://docs.example.com/page-${index}`);
		const code = [`${links.join(' ')} gs://acme-assets/marketing/hero.png`];
		const isWanted = (src: string) => isReadableSource(src, READABLE);
		expect(findStoryImageSources(code, {}, { isWanted })).toEqual(['gs://acme-assets/marketing/hero.png']);
	});
});

describe('isStoryImageTemplateBlocked', () => {
	it.each([
		['https://cdn.acme.com/private/${row.key}.png', true],
		['https://cdn.acme.com/brand/${row.key}.png', false],
		['https://cdn.acme.com/bra${row.key}.png', false],
		['gs://acme-assets/${row.folder}/${row.key}.png', false],
		['https://${row.host}/brand/${row.key}.png', false],
		['gs://${row.bucket}/${row.key}.png', false],
	])('%s → %s', (template, blocked) => {
		expect(isStoryImageTemplateBlocked(template, READABLE)).toBe(blocked);
	});
});

describe('isStoryImageFilledFromRows', () => {
	const templates = [
		'gs://acme-assets/${encodeURIComponent(row.key)}.png',
		'gs://acme-assets/${row.folder}/${row.key}.jpg',
		'gs://acme-assets/${customerId}.gif',
	];
	const queries = {
		products: {
			columns: ['key', 'folder', 'customerId'],
			data: [
				{ key: 'Team photo', folder: 'team', customerId: 'private' },
				{ key: 'logo', folder: 'brand/2024', customerId: 'acme' },
			],
		},
	};

	it.each([
		['a URL-encoded value of the named column', 'gs://acme-assets/Team%20photo.png', true],
		['values of one row, a folder holding a slash', 'gs://acme-assets/brand/2024/logo.jpg', true],
		['a value of a column the template does not name', 'gs://acme-assets/private.png', false],
		['a bare variable, which names no column', 'gs://acme-assets/private.gif', false],
		['values taken from two rows', 'gs://acme-assets/team/logo.jpg', false],
		['a value no row holds', 'gs://acme-assets/secret.png', false],
		['another bucket', 'gs://other-bucket/logo.png', false],
	])('%s → %s', (_label, src, expected) => {
		expect(isStoryImageFilledFromRows(src, templates, queries)).toBe(expected);
	});
});

describe('readEmbeddableStoryImages', () => {
	it('drops failures, keeps the smaller images past one that does not fit, and stops reading after', async () => {
		const large = `data:image/png;base64,${'a'.repeat(MAX_STORY_EXPORT_IMAGE_BYTES / 2 + 1)}`;
		const small = 'data:image/png;base64,a';
		const sources = Array.from({ length: 25 }, (_, index) => `gs://b/${index}.png`);
		const readBatch = vi.fn(async (batch: string[]) =>
			Object.fromEntries(
				batch.map((src): [string, StoryImageResult] => {
					if (src === 'gs://b/1.png') {
						return [src, { error: 'Not found' }];
					}
					return [src, { dataUri: src === 'gs://b/9.png' ? small : large }];
				}),
			),
		);
		const images = await readEmbeddableStoryImages(sources, readBatch);
		expect(Object.keys(images)).toEqual(['gs://b/0.png', 'gs://b/9.png']);
		expect(readBatch).toHaveBeenCalledTimes(1);
	});

	it('keeps the batches that loaded when another one fails', async () => {
		const sources = Array.from({ length: 15 }, (_, index) => `gs://b/${index}.png`);
		const readBatch = vi
			.fn()
			.mockRejectedValueOnce(new Error('Bad request'))
			.mockImplementation(async (batch: string[]) =>
				Object.fromEntries(batch.map((src) => [src, { dataUri: 'data:image/png;base64,a' }])),
			);
		const images = await readEmbeddableStoryImages(sources, readBatch);
		expect(Object.keys(images)).toEqual(sources.slice(10));
	});
});
