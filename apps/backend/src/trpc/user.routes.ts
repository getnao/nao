import type { ChatPanelSection } from '@nao/shared/types';
import { CHAT_PANEL_SECTIONS, SIDEBAR_MODES, TOOL_CALL_DENSITIES } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { env } from '../env';
import * as groupsConfigQueries from '../queries/groups-config.queries';
import * as memoryQueries from '../queries/memory';
import * as projectQueries from '../queries/project.queries';
import * as discordConfigQueries from '../queries/project-discord-config.queries';
import * as discordLinkQueries from '../queries/project-discord-link.queries';
import * as userQueries from '../queries/user.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import * as userPreferenceQueries from '../queries/user-preference.queries';
import { cleanupContextWorktree } from '../services/context-explorer-git.service';
import { discordService } from '../services/discord';
import { canUseDiscordInProject } from '../services/discord-helpers';
import { dismissGithubStarPrompt, shouldShowGithubStarPrompt } from '../services/github-star-prompt.service';
import { CODE_MANAGED_GROUPS_MESSAGE } from '../services/groups-config-apply.service';
import { addProjectMember } from '../services/membership.service';
import { syncOrganizationSeats } from '../services/organization-seat.service';
import { posthog, PostHogEvent } from '../services/posthog';
import { addTeamMembers } from '../services/team-member';
import { validateAssignableUserGroupIds } from '../services/user-group-availability.service';
import { teamMembersInputSchema } from '../types/team-member';
import type { StoredUserPreferences } from '../types/usage';
import { type DiscordLinkTokenPayload, verifyDiscordLinkToken } from '../utils/discord-link-token';
import { buildUserAddedEmail } from '../utils/email-builders';
import {
	adminProtectedProcedure,
	assertCanRenameUser,
	projectProtectedProcedure,
	protectedProcedure,
	publicProcedure,
} from './trpc';

const CHAT_PANEL_SECTIONS_BEFORE_TRACKING: ChatPanelSection[] = [
	'queries',
	'files',
	'stories',
	'contextWindow',
	'budget',
];

export const userRoutes = {
	hasUsers: publicProcedure.query(async () => {
		return (await userQueries.countUsers()) > 0;
	}),

	get: projectProtectedProcedure.input(z.object({ userId: z.string() })).query(async ({ input, ctx }) => {
		if (input.userId !== ctx.user.id) {
			if (ctx.userRole !== 'admin') {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'Only admins can access other users information' });
			}
			const targetRole = await projectQueries.getUserRoleInProject(ctx.project.id, input.userId);
			if (!targetRole) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found in this project' });
			}
		}

		return userQueries.getUserProfile(input.userId);
	}),

	modify: adminProtectedProcedure
		.input(
			z.object({
				userId: z.string(),
				name: z.string().optional(),
				newRole: z.enum(['user', 'viewer', 'admin', 'context_admin']).optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const previousRole = await projectQueries.getUserRoleInProject(ctx.project.id, input.userId);
			if (!previousRole) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'User not found in this project' });
			}

			if (previousRole === 'admin' && input.newRole && input.newRole !== 'admin') {
				const moreThanOneAdmin = await projectQueries.checkProjectHasMoreThanOneAdmin(ctx.project.id);
				if (!moreThanOneAdmin) {
					throw new TRPCError({
						code: 'BAD_REQUEST',
						message: 'The project must have at least one admin user.',
					});
				}
			}
			const previousName = await userQueries.getUserName(input.userId);
			const shouldRename = !!input.name && input.name !== previousName;
			if (shouldRename) {
				await assertCanRenameUser(ctx.user.id, input.userId, ctx.project.orgId);
			}

			if (input.newRole && input.newRole !== previousRole) {
				await projectQueries.updateProjectMemberRole(ctx.project.id, input.userId, input.newRole);
				if (ctx.project.orgId) {
					await syncOrganizationSeats(ctx.project.orgId);
				}
				const nextRole = await projectQueries.getUserRoleInProject(ctx.project.id, input.userId);
				if (
					ctx.project.path &&
					(previousRole === 'admin' || previousRole === 'context_admin') &&
					nextRole !== 'admin' &&
					nextRole !== 'context_admin'
				) {
					await cleanupContextWorktree(ctx.project.id, ctx.project.path, input.userId);
				}
			}
			if (shouldRename) {
				await userQueries.updateUser(input.userId, input.name!);
			}
		}),

	addUserToProject: adminProtectedProcedure
		.input(
			z.object({
				members: teamMembersInputSchema,
				groupIds: z.array(z.string().min(1)).max(100).default([]),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const projectId = ctx.project.id;
			const groupIds = unique(input.groupIds);
			if (groupIds.length > 0) {
				if (await groupsConfigQueries.isGroupsConfigManaged(projectId)) {
					throw new TRPCError({ code: 'FORBIDDEN', message: CODE_MANAGED_GROUPS_MESSAGE });
				}
				await handleUserGroupQuery(() => validateAssignableUserGroupIds(projectId, groupIds));
			}

			return addTeamMembers({
				members: input.members,
				checkExisting: async (userId) => !!(await projectQueries.getProjectMember(projectId, userId)),
				addMember: async (userId) => {
					await addProjectMember({ userId, projectId, role: env.DEFAULT_USER_ROLE }, groupIds);
				},
				buildEmail: (user, password) =>
					buildUserAddedEmail(user, ctx.project.name, 'project', password, ctx.user.email),
			});
		}),

	getPreferences: protectedProcedure.query(async ({ ctx }) => {
		return toPublicUserPreferences(await userPreferenceQueries.getUserPreferences(ctx.user.id));
	}),

	updatePreferences: protectedProcedure
		.input(
			z.object({
				toolCallDensity: z.enum(TOOL_CALL_DENSITIES).optional(),
				sidebarMode: z.enum(SIDEBAR_MODES).optional(),
				chatPanelSections: z
					.array(z.enum(CHAT_PANEL_SECTIONS))
					.max(CHAT_PANEL_SECTIONS.length)
					.refine((sections) => new Set(sections).size === sections.length, 'Sections must be unique')
					.optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			const update = input.chatPanelSections
				? { ...input, knownChatPanelSections: [...CHAT_PANEL_SECTIONS] }
				: input;
			return toPublicUserPreferences(await userPreferenceQueries.updateUserPreferences(ctx.user.id, update));
		}),

	getGithubStarPrompt: protectedProcedure.query(async ({ ctx }) => {
		return { shouldShow: await shouldShowGithubStarPrompt(ctx.user.id) };
	}),

	dismissGithubStarPrompt: protectedProcedure
		.input(z.object({ starred: z.boolean() }))
		.mutation(async ({ ctx, input }) => {
			await dismissGithubStarPrompt(ctx.user.id);
			const event = input.starred ? PostHogEvent.GithubStarClicked : PostHogEvent.GithubStarPromptDismissed;
			posthog.capture(ctx.user.id, event);
		}),

	getMemorySettings: protectedProcedure.query(async ({ ctx }) => {
		const memoryEnabled = await userQueries.getUserMemoryEnabled(ctx.user.id);
		return { memoryEnabled };
	}),

	getMemories: protectedProcedure.query(async ({ ctx }) => {
		return memoryQueries.getUserMemories(ctx.user.id);
	}),

	getDiscordLinkRequest: protectedProcedure.input(z.object({ token: z.string() })).query(async ({ input }) => {
		const request = await resolveDiscordLinkRequest(input.token);
		return { discordUserName: request.discordUserName };
	}),

	linkDiscordAccount: protectedProcedure.input(z.object({ token: z.string() })).mutation(async ({ input, ctx }) => {
		const request = await resolveDiscordLinkRequest(input.token);
		const role = await projectQueries.getUserRoleInProject(request.projectId, ctx.user.id);
		if (!canUseDiscordInProject(role)) {
			throw new TRPCError({ code: 'FORBIDDEN', message: 'Your account does not have access to this project.' });
		}

		await discordLinkQueries.upsertLinkedDiscordUser({
			projectId: request.projectId,
			discordUserId: request.discordUserId,
			userId: ctx.user.id,
		});
		await discordService.notifyAccountLinked(request.projectId, request.discordUserId, ctx.user.email);
		return { email: ctx.user.email };
	}),
};

function toPublicUserPreferences(
	preferences: StoredUserPreferences,
): Omit<StoredUserPreferences, 'supportRequestSentAt' | 'knownChatPanelSections'> {
	const { supportRequestSentAt: _, knownChatPanelSections, ...publicPreferences } = preferences;
	if (!publicPreferences.chatPanelSections) {
		return publicPreferences;
	}
	return {
		...publicPreferences,
		chatPanelSections: withSectionsAddedSince(publicPreferences.chatPanelSections, knownChatPanelSections),
	};
}

/** Sections released after the user saved theirs are shown, since they never had the chance to hide them. */
function withSectionsAddedSince(
	sections: ChatPanelSection[],
	knownSections: readonly ChatPanelSection[] = CHAT_PANEL_SECTIONS_BEFORE_TRACKING,
): ChatPanelSection[] {
	const addedSections = CHAT_PANEL_SECTIONS.filter(
		(section) => !knownSections.includes(section) && !sections.includes(section),
	);
	return [...sections, ...addedSections];
}

async function resolveDiscordLinkRequest(token: string): Promise<DiscordLinkTokenPayload> {
	const request = verifyDiscordLinkToken(token);
	if (!request) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message: 'This link is invalid or has expired. Mention the bot again to get a new one.',
		});
	}
	const config = await discordConfigQueries.getProjectDiscordConfig(request.projectId);
	if (!config) {
		throw new TRPCError({ code: 'BAD_REQUEST', message: 'Discord is no longer configured for this project.' });
	}
	return request;
}

async function handleUserGroupQuery<T>(operation: () => Promise<T>): Promise<T> {
	try {
		return await operation();
	} catch (error) {
		if (error instanceof userGroupQueries.UserGroupQueryError) {
			throw new TRPCError({ code: error.code, message: error.message });
		}
		throw error;
	}
}

function unique<T>(values: T[]): T[] {
	return [...new Set(values)];
}
