import { useSyncExternalStore } from 'react';

export type McpAppViewer = { id: string; name: string; email: string };

/** What the host lets the page do through the app shell: send a message to the assistant, download a file. */
export type McpAppHostFeatures = { canAsk: boolean; canDownload: boolean };

type McpAppSession = { token: string; viewer: McpAppViewer; host: McpAppHostFeatures };

/** Held in memory only, so the token dies with the frame and never lands in storage another tab could read. */
let currentSession: McpAppSession | null = null;
const listeners = new Set<() => void>();

export function setMcpAppSession(session: McpAppSession | null) {
	currentSession = session;
	for (const listener of listeners) {
		listener();
	}
}

export function getMcpAppAuthorizationHeader(): Record<string, string> {
	return currentSession ? { authorization: `Bearer ${currentSession.token}` } : {};
}

export function useMcpAppViewer(): McpAppViewer | null {
	return useSyncExternalStore(subscribe, getViewer);
}

export function useMcpAppHost(): McpAppHostFeatures | null {
	return useSyncExternalStore(subscribe, getMcpAppHost);
}

export function getMcpAppHost(): McpAppHostFeatures | null {
	return currentSession?.host ?? null;
}

/** Drops an edit capability while the page is shown in a conversation, which may only display the story. */
export function useEditOutsideConversation<T>(edit: T | null): T | null {
	return useMcpAppViewer() ? null : edit;
}

/** Reads the one-time code from the fragment and drops it from the address, so it is never kept in history. */
export function takeEntryFromLocation(): { code: string | null; host: McpAppHostFeatures } {
	const fragment = new URLSearchParams(window.location.hash.slice(1));
	if (window.location.hash) {
		window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
	}
	return {
		code: fragment.get('code'),
		host: { canAsk: fragment.get('ask') === '1', canDownload: fragment.get('download') === '1' },
	};
}

function subscribe(listener: () => void) {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

function getViewer(): McpAppViewer | null {
	return currentSession?.viewer ?? null;
}
