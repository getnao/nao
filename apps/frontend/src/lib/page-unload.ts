let isPageUnloading = false;

/**
 * A blocker that asks to confirm leaving, like an editor with unsaved changes, listens in the capture phase and so has
 * already prevented the default when this listener runs: the user may still stay, so the page is not marked unloading.
 */
export function trackPageUnload(): void {
	window.addEventListener('beforeunload', (event) => {
		isPageUnloading = !event.defaultPrevented;
	});
	window.addEventListener('pageshow', () => {
		isPageUnloading = false;
	});
}

/**
 * Safari and Firefox cut open requests as soon as the page starts to unload, which would show a running answer as
 * failed until the next page loads. Network failures from then on are left pending instead, and the next page resumes
 * the answer.
 */
export async function fetchHeldOnPageUnload(input: RequestInfo | URL, init?: RequestInit): Promise<Response> {
	const response = await fetch(input, init).catch(holdNetworkErrorOnPageUnload);
	if (!response.body) {
		return response;
	}
	return new Response(holdStreamOnPageUnload(response.body), response);
}

function holdStreamOnPageUnload(body: ReadableStream<Uint8Array>): ReadableStream<Uint8Array> {
	const reader = body.getReader();
	return new ReadableStream({
		async pull(controller) {
			const { done, value } = await reader.read().catch(holdNetworkErrorOnPageUnload);
			if (done) {
				controller.close();
			} else {
				controller.enqueue(value);
			}
		},
		cancel: (reason) => reader.cancel(reason),
	});
}

function holdNetworkErrorOnPageUnload(error: unknown): Promise<never> {
	if (isPageUnloading && error instanceof TypeError) {
		return new Promise(() => {});
	}
	throw error;
}
