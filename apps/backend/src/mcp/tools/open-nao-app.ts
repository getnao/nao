import type { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';

import { createMcpAppEntryCode } from '../../services/mcp-app-session.service';
import { OPEN_APP_TOOL_NAME } from '../embed/ui-resources';
import type { McpContext, ToolResult } from '../logging';
import { mcpAppStoryUrl } from '../urls';
import { resolveReadableStory } from './helpers';
import { NAO_DATA_READ_ONLY_TOOL, registerMcpTool } from './register-mcp-tool';

/**
 * Lets the nao app view open the real story page signed in, for this user and project only. The link carries a
 * one-time code that lives a minute, and stays out of the call log, which only keeps the text content.
 */
export function registerOpenNaoAppTool(server: McpServer, ctx: McpContext) {
	registerMcpTool(server, ctx, {
		name: OPEN_APP_TOOL_NAME,
		annotations: NAO_DATA_READ_ONLY_TOOL,
		title: 'Open nao App',
		description: 'Internal to the nao app view, which calls it to open a story in nao. Never call it yourself.',
		inputSchema: { storyId: z.string().describe('The story id.') },
		outputSchema: { url: z.string().describe('Short signed-in link to the story page, to load in the app view.') },
		_meta: { ui: { visibility: ['app'] } },
		errorMessage: (error) => (error instanceof Error ? error.message : 'nao could not be opened.'),
		handler: async ({ storyId }: { storyId: string }): Promise<ToolResult> => {
			const story = await resolveReadableStory(storyId, ctx);
			const entryCode = await createMcpAppEntryCode(ctx.userId, ctx.projectId);
			return {
				content: [{ type: 'text', text: 'The signed-in link is in structuredContent.url.' }],
				structuredContent: { url: mcpAppStoryUrl(story.id, entryCode) },
			};
		},
	});
}
