import { join, resolve } from 'node:path';

import { build } from 'vite';

import {
	STORY_FRAME_CORS_HEADERS,
	STORY_FRAME_ORIGIN,
	STORY_RUNTIME_MODULES,
	STORY_RUNTIME_PATH,
	STORY_STANDALONE_RUNTIME_FILE,
} from '../../shared/src/story-app';
import type { InlineConfig, Plugin, ResolvedConfig, Rollup } from 'vite';

const ENTRY_DIR = 'src/story-runtime';
const RUNTIME_DIR = STORY_RUNTIME_PATH.slice(1);
const ENTRY_NAMES = [...new Set(Object.values(STORY_RUNTIME_MODULES))];
const STANDALONE_ENTRY = 'standalone.ts';
const STANDALONE_URL = `${STORY_RUNTIME_PATH}/${STORY_STANDALONE_RUNTIME_FILE}`;
const RUNTIME_URL_PREFIX = `${STORY_RUNTIME_PATH}/`;
const RUNTIME_CHUNKS_PREFIX = `${STORY_RUNTIME_PATH}/chunks/`;
const IMMUTABLE_CACHE_CONTROL = 'public, max-age=31536000, immutable';

/**
 * Runtime sources (and the shared modules they import) run inside the story frame, which has no fast-refresh preamble:
 * keep them out of `@vitejs/plugin-react`.
 */
export const STORY_RUNTIME_SOURCES = /\/(frontend\/src\/story-runtime|shared\/src)\//;

export function storyRuntime(): Plugin {
	let config: ResolvedConfig;
	let standaloneSource: Promise<string> | null = null;
	let esmFiles: Promise<Map<string, string | Uint8Array>> | null = null;

	const getEsmFiles = (): Promise<Map<string, string | Uint8Array>> => {
		if (!esmFiles) {
			esmFiles = buildEsmFiles(config.root).catch((error) => {
				esmFiles = null;
				throw error;
			});
		}
		return esmFiles;
	};

	return {
		name: 'nao:story-runtime',
		/**
		 * The app never imports the runtime: only story frames load it. Scanning it with the pages keeps
		 * its libraries out of on-demand discovery, whose reload breaks the app's pending lazy imports.
		 */
		config() {
			return {
				server: { cors: { preflightContinue: true } },
				optimizeDeps: { entries: ['**/*.html', `${ENTRY_DIR}/*.ts`] },
			};
		},
		configResolved(resolved) {
			config = resolved;
		},
		configureServer(server) {
			server.watcher.on('change', (file) => {
				if (STORY_RUNTIME_SOURCES.test(file)) {
					standaloneSource = null;
					esmFiles = null;
				}
			});
			server.httpServer?.once('listening', () => {
				void getEsmFiles().catch(() => undefined);
			});
			server.middlewares.use((request, response, next) => {
				if (request.headers.origin === STORY_FRAME_ORIGIN) {
					for (const [name, value] of Object.entries(STORY_FRAME_CORS_HEADERS)) {
						response.setHeader(name, value);
					}
				}
				if (request.method === 'OPTIONS') {
					response.statusCode = 204;
					response.end();
					return;
				}
				next();
			});
			server.middlewares.use(async (request, response, next) => {
				const pathname = request.url?.split('?', 1)[0] ?? '';
				if (pathname === STANDALONE_URL) {
					try {
						standaloneSource ??= buildStandaloneSource(config.root);
						response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
						response.end(await standaloneSource);
					} catch (error) {
						standaloneSource = null;
						next(error);
					}
					return;
				}
				if (!pathname.startsWith(RUNTIME_URL_PREFIX)) {
					next();
					return;
				}
				try {
					const files = await getEsmFiles();
					const content = files.get(pathname);
					if (content === undefined) {
						response.statusCode = 404;
						response.end();
						return;
					}
					response.setHeader('Content-Type', 'text/javascript; charset=utf-8');
					response.setHeader(
						'Cache-Control',
						pathname.startsWith(RUNTIME_CHUNKS_PREFIX) ? IMMUTABLE_CACHE_CONTROL : 'no-cache',
					);
					response.end(content);
				} catch (error) {
					next(error);
				}
			});
		},
		async closeBundle() {
			if (config.command !== 'build') {
				return;
			}
			await build(esmBuildConfig(config.root, join(config.build.outDir, RUNTIME_DIR), true));
			await build(standaloneBuildConfig(config.root, join(config.build.outDir, RUNTIME_DIR), true));
			config.logger.info(
				`built ${RUNTIME_DIR}/ (${ENTRY_NAMES.length} modules + ${STORY_STANDALONE_RUNTIME_FILE})`,
			);
		},
	};
}

/**
 * In dev, serving the built ESM runtime collapses thousands of raw Vite module requests (especially `lucide-react`
 * chunks inside opaque-origin iframes) into a handful of pre-bundled files, matching production behaviour.
 */
async function buildEsmFiles(root: string): Promise<Map<string, string | Uint8Array>> {
	const result = await build(esmBuildConfig(root, '', false));
	const outputs = (Array.isArray(result) ? result : [result]) as Rollup.RollupOutput[];
	const files = new Map<string, string | Uint8Array>();
	for (const output of outputs) {
		for (const item of output.output) {
			files.set(`${RUNTIME_URL_PREFIX}${item.fileName}`, item.type === 'chunk' ? item.code : item.source);
		}
	}
	return files;
}

function esmBuildConfig(root: string, outDir: string, write: boolean): InlineConfig {
	return {
		configFile: false,
		root,
		logLevel: 'warn',
		mode: 'production',
		define: { 'process.env.NODE_ENV': JSON.stringify('production') },
		esbuild: { jsx: 'automatic', jsxDev: false },
		resolve: { alias: { '@': resolve(root, 'src') } },
		build: {
			outDir,
			write,
			emptyOutDir: write,
			copyPublicDir: false,
			modulePreload: { polyfill: false },
			rollupOptions: {
				preserveEntrySignatures: 'strict',
				input: Object.fromEntries(ENTRY_NAMES.map((name) => [name, resolve(root, ENTRY_DIR, `${name}.ts`)])),
				output: {
					entryFileNames: '[name].js',
					chunkFileNames: 'chunks/[name]-[hash].js',
				},
			},
		},
	};
}

/** In dev the standalone runtime is built on first request and kept until a runtime source changes. */
async function buildStandaloneSource(root: string): Promise<string> {
	const output = (await build(standaloneBuildConfig(root, '', false))) as Rollup.RollupOutput[];
	const chunk = output[0].output.find((file): file is Rollup.OutputChunk => file.type === 'chunk');
	if (!chunk) {
		throw new Error('The standalone story runtime produced no output.');
	}
	return chunk.code;
}

function standaloneBuildConfig(root: string, outDir: string, write: boolean): InlineConfig {
	return {
		configFile: false,
		root,
		logLevel: 'warn',
		mode: 'production',
		define: {
			'process.env.NODE_ENV': JSON.stringify('production'),
			'import.meta.env.STORY_STANDALONE': 'true',
		},
		esbuild: { jsx: 'automatic', jsxDev: false },
		resolve: { alias: { '@': resolve(root, 'src') } },
		build: {
			outDir,
			write,
			emptyOutDir: false,
			copyPublicDir: false,
			lib: {
				entry: resolve(root, ENTRY_DIR, STANDALONE_ENTRY),
				formats: ['iife'],
				name: 'naoStoryStandaloneRuntime',
				fileName: () => STORY_STANDALONE_RUNTIME_FILE,
			},
		},
	};
}
