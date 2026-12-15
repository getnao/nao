import { sha256 } from '@noble/hashes/sha2.js';
import {
	STORY_BRAND_FONT_FILES,
	STORY_BRAND_FONT_PATH,
	STORY_HOST_MODULE,
	STORY_RUNTIME_MODULES,
} from '@nao/shared/story-app';
import { composeStoryDocument, escapeScript, storyStylesheets } from '@nao/shared/story-document';
import { storyMapTileCspSources } from '@nao/shared/story-map-tiles';
import { FONT_STYLESHEET_HOSTS } from '@nao/shared/story-theme';
import type { StoryApp, StoryStateSnapshot } from '@nao/shared/story-app';
import type { StoryTheme } from '@nao/shared/story-theme';

export interface StoryRuntimeLocation {
	baseUrl: string;
	extension: '.js' | '.ts';
}

export interface StoryFrameDocumentInput {
	app: StoryApp;
	styles: string[];
	theme: StoryTheme;
	state: StoryStateSnapshot;
	runtime: StoryRuntimeLocation;
	channel: string;
}

/** Assembles the HTML a custom story runs in. */
export function buildStoryFrameDocument(input: StoryFrameDocumentInput): string {
	const runtimeOrigin = new URL(input.runtime.baseUrl).origin;
	const importMapScript = escapeScript(JSON.stringify(importMap(input.runtime)));
	const boot = {
		kind: input.app.kind,
		source: input.app.bundle,
		theme: input.theme,
		state: input.state,
		channel: input.channel,
	};
	const bootScript = `\nimport { bootStory } from ${JSON.stringify(STORY_HOST_MODULE)};\nbootStory(${escapeScript(
		JSON.stringify(boot),
	)});\n`;
	const importMapHash = sha256Source(importMapScript);
	const bootHash = sha256Source(bootScript);

	const fontHosts = FONT_STYLESHEET_HOSTS.map((host) => `https://${host}`).join(' ');
	const tileHosts = storyMapTileCspSources().join(' ');
	const csp = [
		`default-src 'none'`,
		`script-src ${importMapHash} ${bootHash} blob: ${runtimeOrigin}`,
		`style-src 'unsafe-inline' ${fontHosts}`,
		`font-src data: ${runtimeOrigin} ${fontHosts}`,
		`img-src data: blob: ${tileHosts}`,
		`connect-src 'none'`,
		`base-uri 'none'`,
		`form-action 'none'`,
	].join('; ');

	return composeStoryDocument(input.app, {
		head: [
			`<meta charset="utf-8">`,
			`<meta http-equiv="Content-Security-Policy" content="${csp}">`,
			`<meta name="viewport" content="width=device-width, initial-scale=1">`,
			`<script type="importmap">${importMapScript}</script>`,
			`<style>${brandFontFaces(runtimeOrigin)}</style>`,
			storyStylesheets(input.theme, input.styles),
		].join('\n'),
		body: `<script type="module">${bootScript}</script>`,
	});
}

/** Declared even where a machine has a font of that name, so every viewer sees the same face. */
function brandFontFaces(origin: string): string {
	return Object.entries(STORY_BRAND_FONT_FILES)
		.map(
			([weight, file]) =>
				`@font-face{font-family:'Borna';src:url('${origin}${STORY_BRAND_FONT_PATH}/${file}') format('opentype');font-weight:${weight};font-style:normal;font-display:swap}`,
		)
		.join('');
}

function importMap(runtime: StoryRuntimeLocation): { imports: Record<string, string> } {
	return {
		imports: Object.fromEntries(
			Object.entries(STORY_RUNTIME_MODULES).map(([specifier, file]) => [
				specifier,
				`${runtime.baseUrl}${file}${runtime.extension}`,
			]),
		),
	};
}

function sha256Source(source: string): string {
	const digest = sha256(new TextEncoder().encode(source));
	return `'sha256-${btoa(String.fromCharCode(...digest))}'`;
}
