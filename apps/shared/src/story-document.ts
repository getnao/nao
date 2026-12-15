import type { StoryApp, StoryExportData } from './story-app';
import {
	STORY_DOCUMENT_SLOTS,
	STORY_HOST_MODULE,
	STORY_STANDALONE_RUNTIME_GLOBAL,
	STORY_STYLE_ATTRIBUTE,
	STORY_THEME_STYLE_ID,
} from './story-app';
import { KIT_STYLES } from './story-kit-styles';
import { storyMapTileCspSources } from './story-map-tiles';
import type { StoryTheme } from './story-theme';
import { FONT_STYLESHEET_HOSTS, storyThemeToCssVars } from './story-theme';

export interface StoryExportDocumentInput {
	title: string;
	app: StoryApp;
	styles: string[];
	theme: StoryTheme;
	runtime: string;
	data: StoryExportData;
}

export interface StoryDocumentParts {
	head: string;
	body: string;
}

const PAYLOAD_ELEMENT_ID = 'nao-story-export';
const DATE_MARKER = '$naoDate';

/**
 * A downloaded custom story runs the same code as in the app: the standalone runtime, the story bundle and the data
 * it queries are embedded, so charts keep their tooltips and decks their navigation, offline and without the host.
 */
export function buildStoryExportDocument(input: StoryExportDocumentInput): string {
	const payload = {
		runtime: input.runtime,
		boot: { kind: input.app.kind, source: input.app.bundle, theme: input.theme, exportData: input.data },
	};
	return composeStoryDocument(input.app, {
		head: [
			`<meta charset="utf-8">`,
			`<meta http-equiv="Content-Security-Policy" content="${exportContentSecurityPolicy()}">`,
			`<meta name="viewport" content="width=device-width, initial-scale=1">`,
			`<title>${escapeAttribute(input.title)}</title>`,
			storyStylesheets(input.theme, input.styles),
		].join('\n'),
		body: [
			`<script type="application/json" id="${PAYLOAD_ELEMENT_ID}">${escapeScript(JSON.stringify(payload, encodeDates))}</script>`,
			`<script>${EXPORT_LOADER}</script>`,
		].join('\n'),
	});
}

/**
 * A React story gets the host's skeleton with a `#root` to mount into; an HTML story keeps its page shell and the
 * host's head and boot script fill the slots the build placed in it.
 */
export function composeStoryDocument(app: StoryApp, parts: StoryDocumentParts): string {
	if (app.kind === 'react') {
		return `<!doctype html>
<html>
<head>
${parts.head}
</head>
<body>
<div id="root"></div>
${parts.body}
</body>
</html>`;
	}
	const withHead = fillSlot(app.pageShell, STORY_DOCUMENT_SLOTS.head, parts.head);
	return fillSlot(withHead, STORY_DOCUMENT_SLOTS.body, parts.body);
}

function fillSlot(pageShell: string, slot: string, content: string): string {
	const pieces = pageShell.split(slot);
	if (pieces.length !== 2) {
		throw new Error('This HTML story was not built by the current version of nao. Publish it again.');
	}
	return pieces.join(content);
}

/** Scripts only come from the page itself: no request can leave it except for the theme fonts and map tiles. */
function exportContentSecurityPolicy(): string {
	const fontHosts = FONT_STYLESHEET_HOSTS.map((host) => `https://${host}`).join(' ');
	const tileHosts = storyMapTileCspSources().join(' ');
	return [
		`default-src 'none'`,
		`script-src 'unsafe-inline' blob:`,
		`style-src 'unsafe-inline' ${fontHosts}`,
		`font-src data: ${fontHosts}`,
		`img-src data: blob: ${tileHosts}`,
		`connect-src 'none'`,
		`base-uri 'none'`,
		`form-action 'none'`,
	].join('; ');
}

/** Query rows reach the frame with their `Date`s intact; JSON would flatten them to strings, so they are tagged. */
function encodeDates(this: Record<string, unknown>, key: string, value: unknown): unknown {
	const raw = this[key];
	if (raw instanceof Date) {
		return { [DATE_MARKER]: raw.toISOString() };
	}
	if (typeof raw === 'bigint') {
		return Number(raw);
	}
	return value;
}

/**
 * Loads the runtime from a blob, exposes each of its modules to the import map under its bare specifier,
 * then boots the story the way the frame does.
 */
const EXPORT_LOADER = `
(() => {
	const payload = JSON.parse(document.getElementById(${JSON.stringify(PAYLOAD_ELEMENT_ID)}).textContent, (key, value) =>
		value && typeof value === 'object' && ${JSON.stringify(DATE_MARKER)} in value ? new Date(value[${JSON.stringify(DATE_MARKER)}]) : value,
	);
	const toModuleUrl = (source) => URL.createObjectURL(new Blob([source], { type: 'text/javascript' }));
	const isIdentifier = (name) => /^[A-Za-z_$][\\w$]*$/.test(name);
	const shimSource = (specifier, namespace) => {
		const names = Object.keys(namespace).filter((name) => name !== 'default' && isIdentifier(name));
		return [
			'const m = globalThis[' + JSON.stringify(${JSON.stringify(STORY_STANDALONE_RUNTIME_GLOBAL)}) + '][' + JSON.stringify(specifier) + '];',
			'default' in namespace ? 'export default m.default;' : '',
			names.length > 0 ? 'export const { ' + names.join(', ') + ' } = m;' : '',
		].join('\\n');
	};

	const runtime = document.createElement('script');
	runtime.src = toModuleUrl(payload.runtime);
	runtime.onload = () => {
		const modules = globalThis[${JSON.stringify(STORY_STANDALONE_RUNTIME_GLOBAL)}];
		const imports = {};
		for (const [specifier, namespace] of Object.entries(modules)) {
			imports[specifier] = toModuleUrl(shimSource(specifier, namespace));
		}
		const importMap = document.createElement('script');
		importMap.type = 'importmap';
		importMap.textContent = JSON.stringify({ imports });
		document.head.append(importMap);

		globalThis.__naoStoryBoot = payload.boot;
		const boot = document.createElement('script');
		boot.type = 'module';
		boot.textContent = 'import { bootStory } from ' + JSON.stringify(${JSON.stringify(STORY_HOST_MODULE)}) + '; bootStory(globalThis.__naoStoryBoot);';
		document.body.append(boot);
	};
	document.body.append(runtime);
})();
`;

export { STORY_THEME_STYLE_ID };

export interface StoryStylesheetsOptions {
	/** Loads theme font stylesheets without blocking first paint; the runtime activates them once fetched. */
	nonBlockingFonts?: boolean;
}

/** Theme fonts and variables, base and kit styles, then the story's own CSS: shared by the frame and downloads. */
export function storyStylesheets(theme: StoryTheme, styles: string[], options: StoryStylesheetsOptions = {}): string {
	const fontLinks = options.nonBlockingFonts
		? nonBlockingFontLinks(theme.text.fontStylesheets)
		: theme.text.fontStylesheets.map((href) => `<link rel="stylesheet" href="${escapeAttribute(href)}">`);
	const storyStyles = styles.map((css) => `<style ${STORY_STYLE_ATTRIBUTE}>${escapeStyle(css)}</style>`);
	return [
		...fontLinks,
		`<style id="${STORY_THEME_STYLE_ID}">${escapeStyle(storyThemeStyles(theme))}</style>`,
		`<style>${BASE_STYLES}</style>`,
		`<style>${KIT_STYLES}</style>`,
		...storyStyles,
	].join('\n');
}

function nonBlockingFontLinks(stylesheets: string[]): string[] {
	const preconnects = new Set<string>();
	for (const href of stylesheets) {
		try {
			const { origin, hostname } = new URL(href);
			preconnects.add(`<link rel="preconnect" href="${escapeAttribute(origin)}">`);
			if (hostname === 'fonts.googleapis.com') {
				preconnects.add(`<link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>`);
			}
		} catch {
			// Ignore malformed URLs; the stylesheet link itself is left as-is.
		}
	}
	return [
		...preconnects,
		...stylesheets.map(
			(href) => `<link rel="stylesheet" href="${escapeAttribute(href)}" media="print" data-nao-font>`,
		),
	];
}

export function storyThemeStyles(theme: StoryTheme): string {
	const declarations = Object.entries(storyThemeToCssVars(theme))
		.map(([name, value]) => `${name}:${value}`)
		.join(';');
	return `:root{${declarations}}`;
}

/** JSON is valid JS, but `</script>` inside a string would still end the block; escaping `<` closes that door. */
export function escapeScript(json: string): string {
	return json.replaceAll('<', '\\u003c');
}

export function escapeAttribute(value: string): string {
	return value.replaceAll('&', '&amp;').replaceAll('"', '&quot;').replaceAll('<', '&lt;');
}

const BASE_STYLES = `
*,*::before,*::after{box-sizing:border-box}
html,body{margin:0;min-height:100%}
body{background:var(--background);color:var(--story-body-color);font-family:var(--font-sans);font-size:var(--story-body-size);line-height:var(--story-line-height);-webkit-font-smoothing:antialiased}
h1,h2,h3,h4,h5,h6{font-family:var(--font-heading);color:var(--foreground);letter-spacing:var(--story-heading-tracking);margin:0}
#root{min-height:100vh}
#recharts_measurement_span{line-height:normal}
.nao-story-crash{margin:16px;padding:12px 16px;border-radius:8px;background:#fef2f2;color:#991b1b;font:12px/1.5 ui-monospace,monospace;white-space:pre-wrap}
`;

function escapeStyle(css: string): string {
	return css.replaceAll(/<\/style/gi, '<\\/style');
}
