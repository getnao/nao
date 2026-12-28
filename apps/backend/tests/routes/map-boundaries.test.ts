import Fastify, { type FastifyInstance } from 'fastify';
import { serializerCompiler, validatorCompiler } from 'fastify-type-provider-zod';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	mcpAppProjectId: undefined as string | undefined,
	getUserRoleInProject: vi.fn(),
	getCustomBoundaries: vi.fn(),
	loadBoundarySet: vi.fn(),
}));

vi.mock('../../src/middleware/auth', () => ({
	sessionOrMcpAppAuthMiddleware: async (request: { user?: { id: string }; mcpAppProjectId?: string }) => {
		request.user = { id: 'viewer-id' };
		request.mcpAppProjectId = mocks.mcpAppProjectId;
	},
}));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: mocks.getUserRoleInProject,
	getCustomBoundaries: mocks.getCustomBoundaries,
}));
vi.mock('../../src/utils/map-boundary-resolve', () => ({ loadBoundarySet: mocks.loadBoundarySet }));

import { mapBoundariesRoutes } from '../../src/routes/map-boundaries';
import { HandlerError } from '../../src/utils/error';

describe('GET /api/map-boundaries/:projectId/:key', () => {
	let app: FastifyInstance;

	beforeEach(async () => {
		vi.clearAllMocks();
		mocks.mcpAppProjectId = undefined;
		mocks.getUserRoleInProject.mockResolvedValue('viewer');
		mocks.getCustomBoundaries.mockResolvedValue([]);
		mocks.loadBoundarySet.mockResolvedValue({ geojson: { type: 'FeatureCollection', features: [] } });
		app = Fastify();
		app.setValidatorCompiler(validatorCompiler);
		app.setSerializerCompiler(serializerCompiler);
		app.setErrorHandler((error, _request, reply) => {
			reply.status(error instanceof HandlerError ? error.code : 500).send({ message: error.message });
		});
		await app.register(mapBoundariesRoutes as never, { prefix: '/api/map-boundaries' });
		await app.ready();
	});

	afterEach(async () => {
		await app.close();
	});

	it.each([
		{ signIn: 'nao', mcpAppProjectId: undefined, status: 200 },
		{ signIn: 'the app session of this project', mcpAppProjectId: 'project-1', status: 200 },
		{ signIn: 'the app session of another project', mcpAppProjectId: 'project-2', status: 404 },
	])('answers $status to $signIn', async ({ mcpAppProjectId, status }) => {
		mocks.mcpAppProjectId = mcpAppProjectId;

		const response = await app.inject({ method: 'GET', url: '/api/map-boundaries/project-1/regions' });

		expect(response.statusCode).toBe(status);
		expect(mocks.loadBoundarySet).toHaveBeenCalledTimes(status === 200 ? 1 : 0);
	});
});
