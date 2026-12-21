export const TLS_GROUP_LIST = 'X25519MLKEM768:P-384';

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
	const current = globalThis.fetch as typeof fetch & { tlsGroupsInstalled?: boolean };
	if (current.tlsGroupsInstalled) {
		return;
	}
	const originalFetch = current.bind(globalThis);
	const wrappedFetch = ((input: RequestInfo | URL, init?: RequestInit) => {
		const url = requestUrl(input);
		if (!url || url.protocol !== 'https:') {
			return originalFetch(input, init);
		}
		const groups = tlsGroupsForHost(url.hostname);
		if (!groups) {
			return originalFetch(input, init);
		}
		const bunInit = init as (RequestInit & { tls?: { ecdhCurve?: string } }) | undefined;
		return originalFetch(input, {
			...bunInit,
			tls: { ...bunInit?.tls, ecdhCurve: bunInit?.tls?.ecdhCurve ?? groups },
		});
	}) as typeof fetch & { tlsGroupsInstalled?: boolean };
	wrappedFetch.tlsGroupsInstalled = true;
	globalThis.fetch = wrappedFetch;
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
