const AUTO_FIX_POLL_INTERVAL_MS = 5_000;

export type StoryAutoFix = 'waiting' | 'fixing' | null;

/** `refetchInterval` of a story query: nao fixes the story on the server, so its page asks until the fix ends. */
export function pollWhileAutoFixing(query: { state: { data?: { autoFix?: StoryAutoFix } } }): number | false {
	return query.state.data?.autoFix ? AUTO_FIX_POLL_INTERVAL_MS : false;
}
