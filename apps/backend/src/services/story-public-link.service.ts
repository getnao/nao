import { randomBytes } from 'node:crypto';

import type { UserRole } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';

import type { DBStory } from '../db/abstractSchema';
import * as storyPublicLinkQueries from '../queries/story-public-link.queries';
import type { StorySharingChange } from '../types/notification';
import { logActivity } from './activity';
import { tellOwnerOfSharingChange } from './notification.service';
import { assertProjectAllowsStoryGuests, projectAllowsStoryGuests } from './story-guest.service';

const PUBLIC_LINK_TOKEN_BYTES = 32;

export type PublicLinkActor = { id: string; role: UserRole | null; projectId: string };

export type StoryPublicLinkSettings = {
	publicLinkToken: string | null;
	canEnablePublicLink: boolean;
	/** The project restricts warehouse rows or columns, so not even an admin can turn the link on. */
	isPublicLinkBlockedByProject: boolean;
};

/** Anyone holding the token reads the story, so it only reaches the people who manage the story's share. */
export async function getStoryPublicLinkSettings(
	storyId: string,
	actor: PublicLinkActor,
	canManage: boolean,
): Promise<StoryPublicLinkSettings> {
	if (!canManage) {
		return { publicLinkToken: null, canEnablePublicLink: false, isPublicLinkBlockedByProject: false };
	}
	const [publicLinkToken, projectAllowsLink] = await Promise.all([
		storyPublicLinkQueries.getStoryPublicLinkToken(storyId),
		projectAllowsStoryGuests(actor.projectId),
	]);
	return {
		publicLinkToken,
		canEnablePublicLink: actor.role === 'admin' && projectAllowsLink,
		isPublicLinkBlockedByProject: !projectAllowsLink,
	};
}

/**
 * Only an admin turns a story's public link on, while anyone managing its share may turn it off. The caller checks
 * that the actor manages the share.
 */
export async function setStoryPublicLink(
	story: Pick<DBStory, 'id' | 'archivedAt'>,
	actor: PublicLinkActor,
	enabled: boolean,
): Promise<string | null> {
	if (!enabled) {
		const turnedOff = await storyPublicLinkQueries.turnOffStoryPublicLinks([story.id], {
			userId: actor.id,
			projectId: actor.projectId,
		});
		if (turnedOff.length > 0) {
			tellOwner(story, actor, { kind: 'public_link_off' });
		}
		return null;
	}
	if (actor.role !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only an admin can turn on a public link.' });
	}
	if (story.archivedAt) {
		throw new TRPCError({
			code: 'PRECONDITION_FAILED',
			message: 'Restore this story before turning on its public link.',
		});
	}
	await assertProjectAllowsStoryGuests(actor.projectId);
	const link = await storyPublicLinkQueries.createStoryPublicLink({
		storyId: story.id,
		projectId: actor.projectId,
		token: randomBytes(PUBLIC_LINK_TOKEN_BYTES).toString('base64url'),
		createdByUserId: actor.id,
	});
	if (!link) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'Story not found.' });
	}
	if (link.isNew) {
		await logActivity({
			projectId: actor.projectId,
			userId: actor.id,
			type: 'story.public_link_enabled',
			storyId: story.id,
		});
		tellOwner(story, actor, { kind: 'public_link_on' });
	}
	return link.token;
}

function tellOwner(story: Pick<DBStory, 'id'>, actor: PublicLinkActor, change: StorySharingChange): void {
	tellOwnerOfSharingChange({ projectId: actor.projectId, storyId: story.id, sharerId: actor.id, change });
}
