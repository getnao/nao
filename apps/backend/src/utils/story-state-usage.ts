import { STORY_APP_MANIFEST_PATH, STORY_HTML_API_GLOBAL } from '@nao/shared/story-app';

const SCRIPT_FILE = /\.[jt]sx?$/i;
const LOCAL_STATE_HOOK = /\buse(?:State|Reducer)\s*[(<]/;
const SAVED_STATE_USAGE = new RegExp(
	`\\buse(?:Shared)?StoryState\\b|\\b${STORY_HTML_API_GLOBAL}\\.(?:state|sharedState)\\.`,
);

/** React state the story keeps only for the visit: what the agent could turn into saved state. */
export function storyHasLocalState(files: { path: string; content: string }[]): boolean {
	return (
		!optsOutOfRememberedState(files) &&
		files.some((file) => SCRIPT_FILE.test(file.path) && LOCAL_STATE_HOOK.test(file.content))
	);
}

export function storyUsesState(files: { content: string }[]): boolean {
	return files.some((file) => SAVED_STATE_USAGE.test(file.content));
}

/** `"rememberState": false` in the manifest records that the story's local state is only transient UI. */
function optsOutOfRememberedState(files: { path: string; content: string }[]): boolean {
	const manifest = files.find((file) => file.path === STORY_APP_MANIFEST_PATH);
	if (!manifest) {
		return false;
	}
	try {
		const parsed: unknown = JSON.parse(manifest.content);
		return (
			typeof parsed === 'object' && parsed !== null && 'rememberState' in parsed && parsed.rememberState === false
		);
	} catch {
		return false;
	}
}
