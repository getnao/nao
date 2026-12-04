import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const cloud = vi.hoisted(() => ({
	send: vi.fn(),
	getAccessToken: vi.fn(),
}));

vi.mock('@aws-sdk/client-s3', async (importOriginal) => {
	const actual = await importOriginal<typeof import('@aws-sdk/client-s3')>();
	return {
		...actual,
		S3Client: class {
			send = cloud.send;
		},
	};
});
vi.mock('@aws-sdk/credential-providers', () => ({ fromNodeProviderChain: vi.fn() }));
vi.mock('google-auth-library', () => ({
	GoogleAuth: class {
		getAccessToken = cloud.getAccessToken;
	},
}));

vi.mock('../../src/env', async (importOriginal) => {
	const actual = await importOriginal<typeof import('../../src/env')>();
	return {
		...actual,
		env: { ...actual.env, NAO_READABLE_BUCKETS: ['gs://acme-assets/marketing', 's3://acme-assets/marketing'] },
	};
});
vi.mock('../../src/queries/project.queries', () => ({ getAgentSettings: vi.fn() }));
vi.mock('../../src/utils/safe-fetch', () => ({ safeFetchBytes: vi.fn() }));

import { readableSourcesFromSettings, readSource } from '../../src/services/source-reader';
import * as safeFetchModule from '../../src/utils/safe-fetch';

const OPTIONS = { maxBytes: 1024, accept: '*/*' };

describe('readableSourcesFromSettings', () => {
	it('keeps https hosts and only the buckets inside the operator ceiling', () => {
		const readableSources = [
			'https://cdn.acme.com',
			'gs://acme-assets/marketing/2026',
			'gs://acme-assets',
			's3://x-y-z',
		];
		expect(readableSourcesFromSettings({ readableSources })).toEqual([
			'https://cdn.acme.com',
			'gs://acme-assets/marketing/2026',
		]);
	});
});

describe('readSource', () => {
	it('enforces the operator ceiling even if passed a broader project list', async () => {
		await expect(readSource('gs://acme-assets/private/a.csv', ['gs://acme-assets'], OPTIONS)).rejects.toThrow(
			/cannot read/,
		);
	});

	it('refuses a source outside the readable sources without reading it', async () => {
		vi.mocked(safeFetchModule.safeFetchBytes).mockClear();
		await expect(readSource('https://evil.com/data.csv', ['https://cdn.acme.com'], OPTIONS)).rejects.toThrow(
			/cannot read/,
		);
		expect(safeFetchModule.safeFetchBytes).not.toHaveBeenCalled();
	});

	it('refuses an https link that redirects off the readable sources', async () => {
		vi.mocked(safeFetchModule.safeFetchBytes).mockResolvedValue({
			bytes: Buffer.from('a'),
			contentType: 'text/csv',
			url: 'https://evil.com/data.csv',
		});
		await expect(readSource('https://cdn.acme.com/data.csv', ['https://cdn.acme.com'], OPTIONS)).rejects.toThrow(
			/redirected/,
		);
	});
});

describe.each(['s3', 'gs'] as const)('readSource bucket streaming (%s)', (scheme) => {
	const allowed = [`${scheme}://acme-assets/marketing`];
	const source = `${allowed[0]}/a.csv`;
	const options = { ...OPTIONS, maxBytes: 4 };
	const fetchMock = vi.fn();

	beforeEach(() => {
		cloud.send.mockReset();
		cloud.getAccessToken.mockReset().mockResolvedValue('test-token');
		fetchMock.mockReset();
		vi.stubGlobal('fetch', fetchMock);
	});

	afterEach(() => {
		vi.unstubAllGlobals();
		vi.restoreAllMocks();
	});

	function mockTransport(stream: ReadableStream<Uint8Array>) {
		cloud.send.mockResolvedValue({
			Body: { transformToWebStream: () => stream },
			ContentType: 'text/csv',
		});
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200, // Deliberately ignore Range, as a misbehaving server might.
			body: stream,
			headers: new Headers({ 'content-type': 'text/csv' }),
		});
	}

	function expectRangeRequest() {
		if (scheme === 's3') {
			expect(cloud.send).toHaveBeenCalledTimes(1);
			expect(cloud.send.mock.calls[0][0].input).toEqual({
				Bucket: 'acme-assets',
				Key: 'marketing/a.csv',
				Range: 'bytes=0-4',
			});
			expect(cloud.send.mock.calls[0][1].abortSignal).toBeInstanceOf(AbortSignal);
			expect(fetchMock).not.toHaveBeenCalled();
		} else {
			expect(fetchMock).toHaveBeenCalledTimes(1);
			expect(fetchMock).toHaveBeenCalledWith(
				'https://storage.googleapis.com/storage/v1/b/acme-assets/o/marketing%2Fa.csv?alt=media',
				expect.objectContaining({
					headers: expect.objectContaining({ range: 'bytes=0-4', authorization: 'Bearer test-token' }),
					signal: expect.any(AbortSignal),
				}),
			);
			expect(cloud.send).not.toHaveBeenCalled();
		}
	}

	it('reads multiple chunks up to the exact byte limit', async () => {
		const cancel = vi.fn();
		const stream = new ReadableStream<Uint8Array>({
			start(controller) {
				controller.enqueue(Uint8Array.of(1, 2));
				controller.enqueue(Uint8Array.of(3, 4));
				controller.close();
			},
			cancel,
		});
		mockTransport(stream);
		await expect(readSource(source, allowed, options)).resolves.toEqual({
			bytes: Buffer.from([1, 2, 3, 4]), contentType: 'text/csv',
		});
		expectRangeRequest();
		expect(cancel).not.toHaveBeenCalled();
		expect(stream.locked).toBe(false);
	});

	it('rejects and cancels an open stream exceeding maxBytes despite Range', async () => {
		const cancel = vi.fn();
		let pulls = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				pulls++;
				if (pulls === 1) controller.enqueue(Uint8Array.of(1, 2, 3, 4));
				else if (pulls === 2) controller.enqueue(Uint8Array.of(5, 6));
				else controller.close();
			},
			cancel,
		}, { highWaterMark: 0 });
		mockTransport(stream);
		await expect(readSource(source, allowed, options)).rejects.toThrow(/Files are limited/);
		expectRangeRequest();
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(pulls).toBe(2);
		expect(stream.locked).toBe(false);
	});

	it('propagates a stream error after a partial read and attempts cancellation', async () => {
		const failure = new Error('bucket stream failed');
		let pulls = 0;
		const stream = new ReadableStream<Uint8Array>({
			pull(controller) {
				if (++pulls === 1) controller.enqueue(Uint8Array.of(1, 2));
				else controller.error(failure);
			},
		}, { highWaterMark: 0 });
		const reader = stream.getReader();
		const cancel = vi.spyOn(reader, 'cancel');
		vi.spyOn(stream, 'getReader').mockReturnValue(reader);
		mockTransport(stream);
		await expect(readSource(source, allowed, options)).rejects.toBe(failure);
		expectRangeRequest();
		// An errored Web Stream rejects cancel(); the original error must survive.
		expect(cancel).toHaveBeenCalledTimes(1);
		expect(pulls).toBe(2);
		expect(stream.locked).toBe(false);
	});
});
