import { defineConfig } from 'vitest/config';

/** Boots the real server and its FastAPI sidecar per file; see `tests/helpers/e2e-server.ts`. */
export default defineConfig({
	test: {
		include: ['tests/e2e/**/*.test.ts'],
		testTimeout: 60_000,
		hookTimeout: 120_000,
		maxWorkers: 2,
	},
});
