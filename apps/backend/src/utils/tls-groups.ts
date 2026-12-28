export const TLS_GROUP_LIST = 'X25519MLKEM768:P-384';

const MAX_FETCH_REDIRECTS = 20;
const REDIRECT_STATUSES = new Set([301, 302, 303, 307, 308]);

type BunRequestInit = RequestInit & { tls?: { ecdhCurve?: string; rejectUnauthorized?: boolean } };
type InstalledFetch = typeof fetch & { tlsGroupsInstalled?: boolean };

declare module 'bun' {
	interface TLSOptions {
		ecdhCurve?: string;
	}
}

export function postgresSsl(enabled: boolean): { rejectUnauthorized: false; ecdhCurve: string } | undefined {
	if (!enabled) {
		return undefined;
	}
	return { rejectUnauthorized: false, ecdhCurve: TLS_GROUP_LIST };
}

export function nodemailerTls(): { ecdhCurve: string } {
	return { ecdhCurve: TLS_GROUP_LIST };
}

export function tlsGroupsForHost(hostname: string): string | undefined {
	const host = hostname.toLowerCase().replace(/^\[|\]$/g, '');
	if (host === 'github.com' || host.endsWith('.github.com')) {
		return undefined;
	}
	return TLS_GROUP_LIST;
}

export function installOutboundFetchTlsGroups(): void {
	const current = globalThis.fetch as InstalledFetch;
	if (current.tlsGroupsInstalled) {
		return;
	}
	const originalFetch = current.bind(globalThis);
	const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		return fetchWithTlsGroups(originalFetch, input, init);
	}) as InstalledFetch;
	wrappedFetch.tlsGroupsInstalled = true;
	globalThis.fetch = wrappedFetch;
}

async function fetchWithTlsGroups(
	originalFetch: typeof fetch,
	input: RequestInfo | URL,
	init?: RequestInit,
): Promise<Response> {
	const url = requestUrl(input);
	if (!url) {
		return originalFetch(input, init);
	}
	if (redirectMode(input, init) !== 'follow') {
		if (url.protocol !== 'https:') {
			return originalFetch(input, init);
		}
		return originalFetch(input, withTlsGroups(url, init));
	}
	return followRedirectsWithTlsGroups(originalFetch, input, init, url);
}

async function followRedirectsWithTlsGroups(
	originalFetch: typeof fetch,
	input: RequestInfo | URL,
	init: RequestInit | undefined,
	startUrl: URL,
): Promise<Response> {
	let currentInit = await replayableRequestInit(input, init);
	let currentUrl = startUrl;
	for (let hop = 0; hop <= MAX_FETCH_REDIRECTS; hop++) {
		const response = await originalFetch(currentUrl, {
			...withTlsGroups(currentUrl, currentInit),
			redirect: 'manual',
		});
		if (!REDIRECT_STATUSES.has(response.status)) {
			return response;
		}
		const location = response.headers.get('location');
		if (!location) {
			return response;
		}
		await response.body?.cancel();
		if (hop === MAX_FETCH_REDIRECTS) {
			throw new TypeError('redirect count exceeded');
		}
		const nextUrl = new URL(location, currentUrl);
		currentInit = redirectedInit(currentInit, response.status, nextUrl.origin !== currentUrl.origin);
		currentUrl = nextUrl;
	}
	throw new TypeError('redirect count exceeded');
}

function withTlsGroups(url: URL, init?: RequestInit): BunRequestInit {
	const bunInit = init as BunRequestInit | undefined;
	if (url.protocol !== 'https:') {
		return { ...bunInit };
	}
	const groups = tlsGroupsForHost(url.hostname);
	if (!groups) {
		if (!bunInit?.tls) {
			return { ...bunInit };
		}
		const tls = { ...bunInit.tls };
		delete tls.ecdhCurve;
		return { ...bunInit, tls };
	}
	return {
		...bunInit,
		tls: { ...bunInit?.tls, ecdhCurve: bunInit?.tls?.ecdhCurve ?? groups },
	};
}

async function replayableRequestInit(input: RequestInfo | URL, init?: RequestInit): Promise<RequestInit> {
	const source = input instanceof Request ? input.clone() : input;
	const merged = requestInit(source, init);
	if (!merged.body || isReusableBody(merged.body)) {
		return merged;
	}
	const encoded = new Response(merged.body);
	const headers = new Headers(merged.headers);
	if (!headers.has('content-type')) {
		const contentType = encoded.headers.get('content-type');
		if (contentType) {
			headers.set('content-type', contentType);
		}
	}
	return {
		...merged,
		headers,
		body: await readBody(encoded, merged.signal),
	};
}

async function readBody(response: Response, signal?: AbortSignal | null): Promise<ArrayBuffer> {
	if (!signal) {
		return response.arrayBuffer();
	}
	throwIfAborted(signal);
	const reader = response.body?.getReader();
	if (!reader) {
		return new ArrayBuffer(0);
	}
	const chunks: Uint8Array[] = [];
	let total = 0;
	const cancelRead = () => {
		void reader.cancel(abortReason(signal));
	};
	signal.addEventListener('abort', cancelRead, { once: true });
	const aborted = waitForAbort(signal);
	try {
		while (true) {
			const { done, value } = await Promise.race([reader.read(), aborted.promise]);
			if (done) {
				break;
			}
			if (value) {
				chunks.push(value);
				total += value.byteLength;
			}
		}
	} catch (error) {
		if (signal.aborted) {
			throw abortReason(signal);
		}
		throw error;
	} finally {
		aborted.stop();
		signal.removeEventListener('abort', cancelRead);
	}
	const body = new Uint8Array(total);
	let offset = 0;
	for (const chunk of chunks) {
		body.set(chunk, offset);
		offset += chunk.byteLength;
	}
	return body.buffer;
}

function waitForAbort(signal: AbortSignal): { promise: Promise<never>; stop: () => void } {
	let onAbort: (() => void) | undefined;
	const promise = new Promise<never>((_, reject) => {
		if (signal.aborted) {
			reject(abortReason(signal));
			return;
		}
		onAbort = () => {
			reject(abortReason(signal));
		};
		signal.addEventListener('abort', onAbort, { once: true });
	});
	return {
		promise,
		stop: () => {
			if (onAbort) {
				signal.removeEventListener('abort', onAbort);
			}
		},
	};
}

function throwIfAborted(signal: AbortSignal): void {
	if (signal.aborted) {
		throw abortReason(signal);
	}
}

function abortReason(signal: AbortSignal): unknown {
	return signal.reason ?? new DOMException('This operation was aborted', 'AbortError');
}

function isReusableBody(body: BodyInit): boolean {
	return (
		typeof body === 'string' ||
		body instanceof ArrayBuffer ||
		ArrayBuffer.isView(body) ||
		(typeof Blob !== 'undefined' && body instanceof Blob) ||
		(typeof URLSearchParams !== 'undefined' && body instanceof URLSearchParams)
	);
}

function requestInit(input: RequestInfo | URL, init?: RequestInit): RequestInit {
	if (!(input instanceof Request)) {
		return { ...init };
	}
	const merged: RequestInit = {
		method: input.method,
		headers: input.headers,
		body: input.body,
		credentials: input.credentials,
		cache: input.cache,
		integrity: input.integrity,
		keepalive: input.keepalive,
		mode: input.mode,
		redirect: input.redirect,
		referrer: input.referrer,
		referrerPolicy: input.referrerPolicy,
		signal: input.signal,
	};
	if (!init) {
		return merged;
	}
	for (const [key, value] of Object.entries(init)) {
		if (value !== undefined) {
			(merged as Record<string, unknown>)[key] = value;
		}
	}
	return merged;
}

function redirectedInit(init: RequestInit, status: number, crossesOrigin: boolean): RequestInit {
	const headers = new Headers(init.headers);
	if (crossesOrigin) {
		headers.delete('authorization');
		headers.delete('cookie');
	}
	const method = (init.method ?? 'GET').toUpperCase();
	if (!rewritesToGet(status, method)) {
		return { ...init, headers, method, redirect: 'follow' };
	}
	headers.delete('content-encoding');
	headers.delete('content-language');
	headers.delete('content-location');
	headers.delete('content-type');
	headers.delete('content-length');
	return {
		...init,
		headers,
		method: 'GET',
		body: undefined,
		redirect: 'follow',
	};
}

function rewritesToGet(status: number, method: string): boolean {
	if ((status === 301 || status === 302) && method === 'POST') {
		return true;
	}
	return status === 303 && method !== 'GET' && method !== 'HEAD';
}

function redirectMode(input: RequestInfo | URL, init?: RequestInit): RequestRedirect {
	if (init?.redirect) {
		return init.redirect;
	}
	if (typeof Request !== 'undefined' && input instanceof Request) {
		return input.redirect;
	}
	return 'follow';
}

function requestUrl(input: RequestInfo | URL): URL | undefined {
	try {
		if (typeof input === 'string') {
			return new URL(input);
		}
		if (input instanceof URL) {
			return input;
		}
		if (typeof Request !== 'undefined' && input instanceof Request) {
			return new URL(input.url);
		}
	} catch {
		return undefined;
	}
	return undefined;
}
