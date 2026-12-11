import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

import tailwindcss from '@tailwindcss/vite';
import { devtools } from '@tanstack/devtools-vite';
import { tanstackRouter } from '@tanstack/router-plugin/vite';
import viteReact from '@vitejs/plugin-react';
import { defineConfig } from 'vite';
import svgr from 'vite-plugin-svgr';

import { STORY_RUNTIME_SOURCES, storyRuntime } from './vite/story-runtime-plugin';
import type { Plugin } from 'vite';

const SHARED_SRC_DIR = fileURLToPath(new URL('../shared/src/', import.meta.url));
const SHARED_INDEX_FILE = fileURLToPath(new URL('../shared/src/index.ts', import.meta.url));
const SHARED_CHART_BUILDER_FILE = fileURLToPath(new URL('../shared/src/chart-builder.tsx', import.meta.url));
const VIRTUAL_SHARED_NO_CHARTS_ID = '\0nao-shared-without-chart-builder.ts';

function readChartBuilderExports(): Set<string> {
	const source = readFileSync(SHARED_CHART_BUILDER_FILE, 'utf8');
	const exportedNames = new Set<string>();
	for (const match of source.matchAll(/export\s+(?:const|let|var|function|class)\s+(\w+)/g)) {
		exportedNames.add(match[1]);
	}
	return exportedNames;
}

function importerUsesChartBuilder(importer: string, chartBuilderExports: ReadonlySet<string>): boolean {
	try {
		const code = readFileSync(importer, 'utf8');
		if (/(?:import|export)\s+\*[\s\S]*?from\s+['"]@nao\/shared['"]/.test(code)) {
			return true;
		}
		for (const match of code.matchAll(/(?:import|export)\s+(?!type\b)\{([^}]+)\}\s+from\s+['"]@nao\/shared['"]/g)) {
			for (const part of match[1].split(',')) {
				const token = part.trim();
				if (!token || token.startsWith('type ')) {
					continue;
				}
				const imported = token.split(/\s+as\s+/)[0].trim();
				if (chartBuilderExports.has(imported)) {
					return true;
				}
			}
		}
		return false;
	} catch {
		return true;
	}
}

function sharedSideEffectFree(): Plugin {
	const chartBuilderExports = readChartBuilderExports();
	const sharedIndexWithoutCharts = readFileSync(SHARED_INDEX_FILE, 'utf8')
		.replace(/^export\s+\*\s+from\s+['"]\.\/chart-builder['"];?\r?\n?/m, '')
		.replace(/from\s+['"]\.\//g, `from '${SHARED_SRC_DIR.replace(/\\/g, '/')}`);

	return {
		name: 'nao-shared-side-effect-free',
		apply: 'build',
		enforce: 'pre',
		async resolveId(source, importer, options) {
			if (source === VIRTUAL_SHARED_NO_CHARTS_ID) {
				return { id: VIRTUAL_SHARED_NO_CHARTS_ID, moduleSideEffects: false };
			}
			if (source === '@nao/shared' && importer && !importerUsesChartBuilder(importer, chartBuilderExports)) {
				return { id: VIRTUAL_SHARED_NO_CHARTS_ID, moduleSideEffects: false };
			}
			const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
			if (resolved && !resolved.external && resolved.id.startsWith(SHARED_SRC_DIR)) {
				return { ...resolved, moduleSideEffects: false };
			}
			return null;
		},
		load(id) {
			if (id === VIRTUAL_SHARED_NO_CHARTS_ID) {
				return sharedIndexWithoutCharts;
			}
			return null;
		},
	};
}

// https://vitejs.dev/config/
export default defineConfig({
	plugins: [
		devtools({
			enhancedLogs: {
				enabled: false,
			},
		}),
		tanstackRouter({
			target: 'react',
			autoCodeSplitting: true,
		}),
		viteReact({ exclude: [/\/node_modules\//, STORY_RUNTIME_SOURCES] }),
		svgr({
			include: '**/*.svg',
			svgrOptions: { exportType: 'default' },
		}),
		tailwindcss(),
		storyRuntime(),
		sharedSideEffectFree(),
	],
	resolve: {
		alias: {
			'@': fileURLToPath(new URL('./src', import.meta.url)),
		},
	},
	server: {
		proxy: {
			'/api': {
				target: 'http://localhost:5005',
			},
			'/mcp': {
				target: 'http://localhost:5005',
			},
			'/.well-known': {
				target: 'http://localhost:5005',
			},
			'/i/': {
				target: 'http://localhost:5005',
			},
			'/c/': {
				target: 'http://localhost:5005',
			},
			'/branding/': {
				target: 'http://localhost:5005',
			},
		},
	},
});
