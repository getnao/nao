import { isMcpServerGranted } from '@nao/shared';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { countAutomationsByMcpServer } from '../queries/automation.queries';
import { claimMcpDiscoveryUser, countMcpConnectedUsers, disconnectMcpUser } from '../queries/mcp-oauth.queries';
import { setMcpServerEnabled, setMcpToolEnabled, setMcpToolsEnabled } from '../queries/project.queries';
import { mcpService } from '../services/mcp';
import { resolveMcpSettingsAccess, resolveMcpUsageAccess } from '../services/user-group-context-access.service';
import { adminProtectedProcedure, canSendProcedure, projectProtectedProcedure, router } from './trpc';

export const mcpRoutes = router({
	getServers: projectProtectedProcedure.query(async ({ ctx }) => {
		const access = await resolveMcpSettingsAccess(ctx.project.id, ctx.user.id, ctx.userRole);
		const [servers, usageAccess, connectedUsers, automations] = await Promise.all([
			mcpService.getServersStatus(ctx.project.id, ctx.user.id, access),
			resolveMcpUsageAccess(ctx.project.id, ctx.user.id),
			countMcpConnectedUsers(ctx.project.id),
			countAutomationsByMcpServer(ctx.project.id, ctx.user.id),
		]);
		return servers.map((server) => ({
			...server,
			usable: isMcpServerGranted(usageAccess, server.name),
			connectedUserCount: connectedUsers.get(server.name) ?? 0,
			automationCount: automations.get(server.name) ?? 0,
		}));
	}),

	getUsableServers: projectProtectedProcedure.query(async ({ ctx }) => {
		const access = await resolveMcpUsageAccess(ctx.project.id, ctx.user.id);
		return mcpService.getServersStatus(ctx.project.id, ctx.user.id, access);
	}),

	getConfigError: projectProtectedProcedure.query(({ ctx }) => mcpService.getConfigError(ctx.project.id)),

	/** Open to every member whatever their groups grant, so an account can always be taken back. */
	disconnect: projectProtectedProcedure
		.input(z.object({ serverName: z.string() }))
		.mutation(({ ctx, input }) => disconnectMcpUser(ctx.user.id, ctx.project.id, input.serverName)),

	discover: adminProtectedProcedure.mutation(async ({ ctx }) => {
		await mcpService.discover(ctx.project.id);
		return mcpService.getServersStatus(ctx.project.id, ctx.user.id);
	}),

	discoverServer: canSendProcedure.input(z.object({ serverName: z.string() })).mutation(async ({ ctx, input }) => {
		const access = await resolveMcpSettingsAccess(ctx.project.id, ctx.user.id, ctx.userRole);
		if (!isMcpServerGranted(access, input.serverName)) {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: 'This MCP server is not available for your user group.',
			});
		}
		if (ctx.userRole !== 'admin') {
			await claimFirstDiscovery(ctx.project.id, input.serverName, ctx.user.id);
		}
		await mcpService.discoverServer(ctx.project.id, input.serverName);
		return mcpService.getServersStatus(ctx.project.id, ctx.user.id, access);
	}),

	setServerEnabled: adminProtectedProcedure
		.input(z.object({ serverName: z.string(), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await setMcpServerEnabled(ctx.project.id, input.serverName, input.enabled);
			await mcpService.applyEnablement(ctx.project.id, input.serverName);
			return mcpService.getServersStatus(ctx.project.id, ctx.user.id);
		}),

	setToolEnabled: adminProtectedProcedure
		.input(z.object({ serverName: z.string(), toolName: z.string(), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await setMcpToolEnabled(ctx.project.id, `${input.serverName}/${input.toolName}`, input.enabled);
			await mcpService.applyEnablement(ctx.project.id, input.serverName);
			return mcpService.getServersStatus(ctx.project.id, ctx.user.id);
		}),

	setToolsEnabled: adminProtectedProcedure
		.input(z.object({ serverName: z.string(), toolNames: z.array(z.string()), enabled: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			const keys = input.toolNames.map((toolName) => `${input.serverName}/${toolName}`);
			await setMcpToolsEnabled(ctx.project.id, keys, input.enabled);
			await mcpService.applyEnablement(ctx.project.id, input.serverName);
			return mcpService.getServersStatus(ctx.project.id, ctx.user.id);
		}),
});

async function claimFirstDiscovery(projectId: string, serverName: string, userId: string): Promise<void> {
	if (await mcpService.hasDiscoveredTools(projectId, serverName)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only admins can rediscover this server.' });
	}
	await claimMcpDiscoveryUser(projectId, serverName, userId);
}
