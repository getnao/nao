import { useSyncExternalStore } from 'react';

export type McpAppViewer = { id: string; name: string; email: string };

type McpAppSession = { token: string; viewer: McpAppViewer };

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

/** Reads the one-time code from the fragment and drops it from the address, so it is never kept in history. */
export function takeEntryCodeFromLocation(): string | null {
	const code = new URLSearchParams(window.location.hash.slice(1)).get('code');
	if (window.location.hash) {
		window.history.replaceState(window.history.state, '', window.location.pathname + window.location.search);
	}
	return code;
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
