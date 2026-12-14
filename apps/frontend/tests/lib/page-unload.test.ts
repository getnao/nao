import { beforeEach, describe, expect, it, vi } from 'vitest';

import type * as PageUnload from '@/lib/page-unload';

type PageUnloadModule = typeof PageUnload;

const networkError = new TypeError('network error');
const abortError = new DOMException('The operation was aborted.', 'AbortError');

let pageUnload: PageUnloadModule;

beforeEach(async () => {
	vi.resetModules();
	vi.stubGlobal('window', new EventTarget());
	pageUnload = await import('@/lib/page-unload');
	pageUnload.trackPageUnload();
});

describe('fetchHeldOnPageUnload', () => {
	it('passes the response through', async () => {
		vi.stubGlobal('fetch', async () => new Response(streamOf(['data: hello']), { status: 201 }));

		const response = await pageUnload.fetchHeldOnPageUnload('/api/agent');

		expect(response.status).toBe(201);
		expect(await response.text()).toBe('data: hello');
	});

	it.each([
		{ failure: 'a network error', error: networkError, unloads: false, expected: 'rejected' },
		{ failure: 'a network error', error: networkError, unloads: true, expected: 'pending' },
		{ failure: 'an abort', error: abortError, unloads: true, expected: 'rejected' },
	])('a stream cut by $failure is $expected when unloading is $unloads', async ({ error, unloads, expected }) => {
		vi.stubGlobal('fetch', async () => new Response(streamOf(['data: hello'], error)));
		const response = await pageUnload.fetchHeldOnPageUnload('/api/agent');
		if (unloads) {
			window.dispatchEvent(new Event('beforeunload'));
		}

		expect(await settlement(response.text())).toBe(expected);
	});

	it.each([
		{ failure: 'a network error', error: networkError, unloads: false, expected: 'rejected' },
		{ failure: 'a network error', error: networkError, unloads: true, expected: 'pending' },
		{ failure: 'an abort', error: abortError, unloads: true, expected: 'rejected' },
	])(
		'a request failing with $failure is $expected when unloading is $unloads',
		async ({ error, unloads, expected }) => {
			vi.stubGlobal('fetch', () => Promise.reject(error));
			if (unloads) {
				window.dispatchEvent(new Event('beforeunload'));
			}

			expect(await settlement(pageUnload.fetchHeldOnPageUnload('/api/agent'))).toBe(expected);
		},
	);

	it('passes network errors on when a blocker asks to confirm leaving the page', async () => {
		vi.stubGlobal('window', new EventTarget());
		window.addEventListener('beforeunload', (event) => event.preventDefault(), { capture: true });
		pageUnload.trackPageUnload();
		vi.stubGlobal('fetch', () => Promise.reject(networkError));
		window.dispatchEvent(new Event('beforeunload', { cancelable: true }));

		expect(await settlement(pageUnload.fetchHeldOnPageUnload('/api/agent'))).toBe('rejected');
	});

	it('passes network errors on again once the page is shown back', async () => {
		vi.stubGlobal('fetch', () => Promise.reject(networkError));
		window.dispatchEvent(new Event('beforeunload'));
		window.dispatchEvent(new Event('pageshow'));

		expect(await settlement(pageUnload.fetchHeldOnPageUnload('/api/agent'))).toBe('rejected');
	});
});

function streamOf(chunks: string[], error?: unknown): ReadableStream<Uint8Array> {
	const encoder = new TextEncoder();
	let index = 0;
	return new ReadableStream({
		pull(controller) {
			if (index < chunks.length) {
				controller.enqueue(encoder.encode(chunks[index++]));
			} else if (error) {
				controller.error(error);
			} else {
				controller.close();
			}
		},
	});
}

async function settlement(promise: Promise<unknown>): Promise<'resolved' | 'rejected' | 'pending'> {
	return Promise.race([
		promise.then(
			() => 'resolved' as const,
			() => 'rejected' as const,
		),
		new Promise<'pending'>((resolve) => setTimeout(() => resolve('pending'), 50)),
	]);
}
