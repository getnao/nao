import { z } from 'zod/v4';

import type { App } from '../app';
import { sessionOrMcpAppAuthMiddleware } from '../middleware/auth';
import * as projectQueries from '../queries/project.queries';
import { HandlerError } from '../utils/error';
import { getCachedBoundary, setCachedBoundary } from '../utils/map-boundary-cache';
import { loadBoundarySet } from '../utils/map-boundary-resolve';
import { consumeRateLimit } from '../utils/rate-limiter';
import { parseAndValidateGeoJson, safeFetch } from '../utils/safe-fetch';

const paramsSchema = z.object({
	projectId: z.string(),
	key: z.string(),
});

const proxyQuerySchema = z.object({
	url: z.string(),
});

export const mapBoundariesRoutes = async (app: App) => {
	app.get(
		'/:projectId/:key',
		{ preHandler: sessionOrMcpAppAuthMiddleware, schema: { params: paramsSchema } },
		async (request, reply) => {
			const { projectId, key } = request.params;

			if (request.mcpAppProjectId && projectId !== request.mcpAppProjectId) {
				throw new HandlerError('NOT_FOUND', `Boundary set "${key}" was not found or could not be loaded.`);
			}
			const userRole = await projectQueries.getUserRoleInProject(projectId, request.user.id);
			if (!userRole) {
				throw new HandlerError('FORBIDDEN', 'You do not have access to this project.');
			}

			const customSets = await projectQueries.getCustomBoundaries(projectId);
			const boundary = await loadBoundarySet(key, customSets);
			if (!boundary) {
				throw new HandlerError('NOT_FOUND', `Boundary set "${key}" was not found or could not be loaded.`);
			}

			return reply
				.header('Content-Type', 'application/json')
				.header('Cache-Control', 'private, max-age=600')
				.send(JSON.stringify(boundary.geojson));
		},
	);

	app.get<{ Querystring: { url: string } }>(
		'/proxy',
		{ preHandler: sessionOrMcpAppAuthMiddleware, schema: { querystring: proxyQuerySchema } },
		async (request, reply) => {
			const { url } = request.query;
			consumeRateLimit('outbound-fetch', request.user.id, request.user.id);

			const cached = getCachedBoundary(url);
			if (cached) {
				return reply
					.header('Content-Type', 'application/json')
					.header('Cache-Control', 'private, max-age=86400')
					.send(JSON.stringify(cached));
			}

			const text = await safeFetch(url);
			const { geojson } = parseAndValidateGeoJson(text);
			setCachedBoundary(url, geojson);

			return reply
				.header('Content-Type', 'application/json')
				.header('Cache-Control', 'private, max-age=86400')
				.send(JSON.stringify(geojson));
		},
	);
};
