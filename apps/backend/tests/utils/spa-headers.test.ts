import fs from 'node:fs';
import path from 'node:path';

import fastifyStatic from '@fastify/static';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';

import { setSpaHeaders } from '../../src/utils/spa-headers';
import { useTemporaryFolders } from '../helpers/temporary-folders';

const createTemporaryFolder = useTemporaryFolders();

describe('setSpaHeaders', () => {
	let app: FastifyInstance;

	beforeEach(async () => {
		const root = createTemporaryFolder('nao-spa-');
		fs.writeFileSync(path.join(root, 'index.html'), '<html></html>');
		fs.mkdirSync(path.join(root, 'assets'));
		fs.writeFileSync(path.join(root, 'assets', 'app.js'), '');
		fs.mkdirSync(path.join(root, 'story-runtime', 'chunks'), { recursive: true });
		fs.writeFileSync(path.join(root, 'story-runtime', 'chunks', 'client-abc.js'), '');
		app = Fastify();
		await app.register(fastifyStatic, { root, prefix: '/', wildcard: false, setHeaders: setSpaHeaders });
		app.setNotFoundHandler((_request, reply) => reply.sendFile('index.html'));
		await app.ready();
	});

	afterEach(async () => {
		await app.close();
	});

	it.each(['/', '/chat/123', '/settings/usage?tab=members', '/app-viewer'])(
		'only lets nao frame the app page %s',
		async (url) => {
			const response = await app.inject({ method: 'GET', url });

			expect(response.statusCode).toBe(200);
			expect(response.headers['content-security-policy']).toBe("frame-ancestors 'self'");
		},
	);

	it.each([
		'/embed/story/story-1?token=abc',
		'/embed/chart/chart-1',
		'/embed/map/map-1',
		'/app-view/stories/story-1',
	])('lets any MCP host frame the embed page %s', async (url) => {
		const response = await app.inject({ method: 'GET', url });

		expect(response.statusCode).toBe(200);
		expect(response.headers['content-security-policy']).toBeUndefined();
	});

	it.each(['/assets/app.js', '/story-runtime/chunks/client-abc.js'])(
		'caches hashed build assets forever without a framing policy (%s)',
		async (url) => {
			const response = await app.inject({ method: 'GET', url });

			expect(response.headers['cache-control']).toBe('public, max-age=31536000, immutable');
			expect(response.headers['content-security-policy']).toBeUndefined();
		},
	);
});
