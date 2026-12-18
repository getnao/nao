import {
	NOTIFICATION_SETTING_KINDS,
	type NotificationCategory,
	type NotificationChannel,
	type UserRole,
} from '@nao/shared/types';
import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import type { DBNotification } from '../db/abstractSchema';
import * as notificationQueries from '../queries/notification.queries';
import * as notificationUnsubscribeQueries from '../queries/notification-unsubscribe.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyDeliveryQueries from '../queries/story-delivery.queries';
import { emailService } from '../services/email';
import { buildCategoryUnsubscribeScope, buildStoryUnsubscribeScope } from '../services/notification-unsubscribe';
import { projectProtectedProcedure, protectedProcedure } from './trpc';

const STORY_SUBSCRIPTION_CHANNELS = ['email', 'slack'] as const;
const SETTING_KIND_IDS = ['requests', 'problems', 'shared', 'refreshes', 'feedback', 'budgets'] as const;

type StorySubscriptionChannel = (typeof STORY_SUBSCRIPTION_CHANNELS)[number];
type StoryChannelSubscription = { available: boolean; subscribed: boolean };
type StorySubscriptionState = Record<StorySubscriptionChannel, StoryChannelSubscription>;

export const notificationRoutes = {
	list: projectProtectedProcedure
		.input(z.object({ limit: z.number().int().min(1).max(100).optional() }).optional())
		.query(async ({ ctx, input }): Promise<DBNotification[]> => {
			return notificationQueries.listNotifications(ctx.user.id, ctx.project.id, input?.limit ?? 30);
		}),

	unreadCount: projectProtectedProcedure.query(async ({ ctx }): Promise<number> => {
		return notificationQueries.countUnread(ctx.user.id, ctx.project.id);
	}),

	markRead: projectProtectedProcedure
		.input(z.object({ notificationId: z.string(), read: z.boolean().default(true) }))
		.mutation(async ({ ctx, input }) => {
			await notificationQueries.markRead(ctx.user.id, input.notificationId, input.read);
			return { success: true };
		}),

	markAllRead: projectProtectedProcedure.mutation(async ({ ctx }) => {
		await notificationQueries.markAllRead(ctx.user.id, ctx.project.id);
		return { success: true };
	}),

	getStorySubscription: protectedProcedure
		.input(z.object({ storyId: z.string() }))
		.query(async ({ ctx, input }): Promise<StorySubscriptionState> => {
			await assertStoryAccess(ctx.user.id, input.storyId);
			const delivery = await storyDeliveryQueries.getByStoryId(input.storyId);
			const activeChannels = new Set(delivery?.enabled ? delivery.channels : []);
			const entries = await Promise.all(
				STORY_SUBSCRIPTION_CHANNELS.map(
					async (channel): Promise<[StorySubscriptionChannel, StoryChannelSubscription]> => {
						if (!activeChannels.has(channel)) {
							return [channel, { available: false, subscribed: false }];
						}
						const scope = buildStoryUnsubscribeScope(channel, input.storyId);
						const unsubscribed = await notificationUnsubscribeQueries.isUnsubscribed(ctx.user.id, scope);
						return [channel, { available: true, subscribed: !unsubscribed }];
					},
				),
			);
			return Object.fromEntries(entries) as StorySubscriptionState;
		}),

	setStorySubscription: protectedProcedure
		.input(
			z.object({
				storyId: z.string(),
				channel: z.enum(STORY_SUBSCRIPTION_CHANNELS),
				subscribed: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await assertStoryAccess(ctx.user.id, input.storyId);
			const scope = buildStoryUnsubscribeScope(input.channel, input.storyId);
			if (input.subscribed) {
				await notificationUnsubscribeQueries.removeUnsubscribe(ctx.user.id, scope);
			} else {
				await notificationUnsubscribeQueries.addUnsubscribe(ctx.user.id, scope);
			}
			return { success: true };
		}),

	getPreferences: projectProtectedProcedure.query(async ({ ctx }) => {
		const scopes = new Set(await notificationUnsubscribeQueries.listScopes(ctx.user.id));
		return {
			emailAvailable: emailService.isEnabled(),
			kinds: listSettingKinds(ctx.userRole).map((kind) => ({
				id: kind.id,
				label: kind.label,
				description: kind.description,
				inboxLocked: kind.inboxLocked,
				channels: {
					in_app: isKindEnabled(scopes, 'in_app', kind.categories) || kind.inboxLocked,
					email: isKindEnabled(scopes, 'email', kind.categories),
					slack: isKindEnabled(scopes, 'slack', kind.categories),
				},
			})),
		};
	}),

	setChannel: projectProtectedProcedure
		.input(
			z.object({
				kindId: z.enum(SETTING_KIND_IDS),
				channel: z.enum(['in_app', 'email', 'slack']),
				enabled: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			const kind = listSettingKinds(ctx.userRole).find((candidate) => candidate.id === input.kindId);
			if (!kind) {
				throw new TRPCError({ code: 'BAD_REQUEST', message: 'Unknown notification kind.' });
			}
			if (kind.inboxLocked && input.channel === 'in_app') {
				throw new TRPCError({ code: 'BAD_REQUEST', message: 'These items always stay in the Inbox.' });
			}
			await Promise.all(
				kind.categories.map((category) => {
					const scope = buildCategoryUnsubscribeScope(input.channel, category);
					return input.enabled
						? notificationUnsubscribeQueries.removeUnsubscribe(ctx.user.id, scope)
						: notificationUnsubscribeQueries.addUnsubscribe(ctx.user.id, scope);
				}),
			);
			return { success: true };
		}),

	setAllForChannel: projectProtectedProcedure
		.input(
			z.object({
				channel: z.enum(['in_app', 'email', 'slack']),
				enabled: z.boolean(),
			}),
		)
		.mutation(async ({ ctx, input }) => {
			await Promise.all(
				listSettingKinds(ctx.userRole).flatMap((kind) => {
					if (kind.inboxLocked && input.channel === 'in_app') {
						return [];
					}
					return kind.categories.map((category) => {
						const scope = buildCategoryUnsubscribeScope(input.channel, category);
						return input.enabled
							? notificationUnsubscribeQueries.removeUnsubscribe(ctx.user.id, scope)
							: notificationUnsubscribeQueries.addUnsubscribe(ctx.user.id, scope);
					});
				}),
			);
			return { success: true };
		}),
};

/** A kind hidden from a member, like budgets for non-admins, is neither listed nor muted for them. */
function listSettingKinds(userRole: UserRole | null) {
	return NOTIFICATION_SETTING_KINDS.filter((kind) => !kind.adminOnly || userRole === 'admin');
}

function isKindEnabled(
	scopes: Set<string>,
	channel: NotificationChannel,
	categories: readonly NotificationCategory[],
): boolean {
	return categories.every((category) => !scopes.has(buildCategoryUnsubscribeScope(channel, category)));
}

async function assertStoryAccess(userId: string, storyId: string): Promise<void> {
	const canAccess = await storyQueries.canUserAccessStory(storyId, userId);
	if (!canAccess) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this story.' });
	}
}
