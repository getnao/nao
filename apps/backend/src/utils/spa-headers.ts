import { STORY_RUNTIME_PATH } from '@nao/shared/story-app';
import type { FastifyReply } from 'fastify';

/** Vite names every built asset after its content hash, so a cached copy never goes stale. */
const BUILT_ASSET_CACHE_CONTROL = 'public, max-age=31536000, immutable';
const STORY_RUNTIME_CHUNKS_PREFIX = `${STORY_RUNTIME_PATH}/chunks/`;

/** Stops other sites from loading the signed-in app in a hidden frame and tricking users into clicking it. */
const FRAME_ANCESTORS_SELF = "frame-ancestors 'self'";

/** Hashed build chunks must 404 when missing (e.g. after a deploy) rather than fall back to index.html. */
export const isBuiltAssetPath = (url: string) =>
	url.startsWith('/assets/') || url.startsWith(STORY_RUNTIME_CHUNKS_PREFIX);

/** Sets the headers of every file the SPA serves, including the index.html fallback. */
export function setSpaHeaders(reply: FastifyReply, filePath: string) {
	const url = reply.request.url;
	if (isBuiltAssetPath(url)) {
		reply.header('cache-control', BUILT_ASSET_CACHE_CONTROL);
	}
	if (filePath.endsWith('.html') && !isMcpHostPagePath(url)) {
		reply.header('content-security-policy', FRAME_ANCESTORS_SELF);
	}
}

/**
 * Pages MCP hosts (Claude, ChatGPT, VS Code…) load in their own iframes: the token-based read-only embeds, and
 * the app pages, which sign in only from a one-time code an MCP tool hands to the host's app view.
 */
function isMcpHostPagePath(url: string) {
	const pathname = url.split('?', 1)[0];
	return ['/embed', '/app-view'].some((prefix) => pathname === prefix || pathname.startsWith(`${prefix}/`));
}
