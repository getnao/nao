import { sha256 } from '@noble/hashes/sha2.js';
import { STORY_HOST_MODULE, STORY_RUNTIME_MODULES, STORY_RUNTIME_PATH } from '@nao/shared/story-app';
import { composeStoryDocument, escapeAttribute, escapeScript, storyStylesheets } from '@nao/shared/story-document';
import { storyMapTileCspSources } from '@nao/shared/story-map-tiles';
import { FONT_STYLESHEET_HOSTS } from '@nao/shared/story-theme';
import type { StoryApp, StoryQueryResult, StoryStateSnapshot } from '@nao/shared/story-app';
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
	fitsContent?: boolean;
	/** Full query results already in memory on the host, so the page renders without waiting for a host round-trip. */
	initialQueries?: Record<string, StoryQueryResult>;
}

const STATIC_IMPORT_PATTERN = /\b(?:import|export)\b[^"'`\n;]*?\bfrom\s*["']([^"']+)["']|\bimport\s*["']([^"']+)["']/g;

/** Assembles the HTML a custom story runs in. */
export function buildStoryFrameDocument(input: StoryFrameDocumentInput): string {
	const runtimeOrigin = new URL(input.runtime.baseUrl).origin;
	const imports = importMap(input.runtime);
	const importMapScript = escapeScript(JSON.stringify(imports));
	const preloadLinks = modulePreloadLinks(input.app, imports.imports);
	const hasInitialQueries = input.initialQueries !== undefined && Object.keys(input.initialQueries).length > 0;
	const boot = {
		kind: input.app.kind,
		source: input.app.bundle,
		theme: input.theme,
		state: input.state,
		channel: input.channel,
		fitsContent: input.fitsContent,
		...(hasInitialQueries && { initialQueries: input.initialQueries }),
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
		`font-src data: ${fontHosts}`,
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
			...preloadLinks,
			storyStylesheets(input.theme, input.styles, { nonBlockingFonts: true }),
		].join('\n'),
		body: `<script type="module">${bootScript}</script>`,
	});
}

/** Where the frame loads the story runtime from: built ESM modules served at `/story-runtime/` in both dev and prod. */
export function storyRuntimeLocation(): StoryRuntimeLocation {
	return { baseUrl: `${window.location.origin}${STORY_RUNTIME_PATH}/`, extension: '.js' };
}

/** Starts fetching `@nao/story-host` and every runtime package the bundle imports in one parallel wave at frame parse time. */
function modulePreloadLinks(app: StoryApp, imports: Record<string, string>): string[] {
	const specifiers = new Set<string>([STORY_HOST_MODULE]);
	if (app.kind === 'react') {
		specifiers.add('react');
		specifiers.add('react-dom/client');
	}
	for (const match of app.bundle.matchAll(STATIC_IMPORT_PATTERN)) {
		const specifier = match[1] ?? match[2];
		if (specifier && Object.hasOwn(imports, specifier)) {
			specifiers.add(specifier);
		}
	}
	return [...specifiers]
		.map((specifier) => imports[specifier])
		.filter((url): url is string => Boolean(url))
		.map((url) => `<link rel="modulepreload" href="${escapeAttribute(url)}" crossorigin>`);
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
