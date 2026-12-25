import { type DateFormatSettings, DEFAULT_DATE_FORMAT_SETTINGS } from '@nao/shared/date';
import { type StoryMapBoundary, storyNamesMapBoundary } from '@nao/shared/story-app';
import type { StoryThemePair } from '@nao/shared/story-theme';
import type { StoryFormat } from '@nao/shared/types';
import { TRPCError } from '@trpc/server';

import { env } from '../env';
import * as projectQueries from '../queries/project.queries';
import * as sharedStoryQueries from '../queries/shared-story.queries';
import * as storyQueries from '../queries/story.queries';
import * as storyFileQueries from '../queries/story-file.queries';
import * as storyPublicLinkQueries from '../queries/story-public-link.queries';
import * as userGroupQueries from '../queries/user-group.queries';
import { buildStoryGuestCodeEmail, buildStoryGuestInviteEmail } from '../utils/email-builders';
import { consumeRateLimit } from '../utils/rate-limiter';
import { isSecureStoryGuestCookie, readStoryGuestToken, serializeStoryGuestCookie } from '../utils/story-guest-cookie';
import {
	generateStoryGuestCode,
	generateStoryGuestToken,
	hashStoryGuestCode,
	STORY_GUEST_CODE_MAX_ATTEMPTS,
	STORY_GUEST_CODE_RESEND_AFTER_MS,
	STORY_GUEST_CODE_TTL_MS,
	storyGuestCodesMatch,
	verifyStoryGuestToken,
} from '../utils/story-guest-token';
import { storyGuestPath } from '../utils/story-links';
import type { StoryQueryDataMap } from '../utils/story-query-data';
import { loadStoryVersionData } from '../utils/story-version-data';
import { readStoryChartPluginSources } from './chart-plugin';
import {
	getActiveThemeForStory,
	getCustomStoryVersion,
	getStandaloneCustomStoryVersion,
	getStoredCustomStoryNarrativesByStoryId,
	getStoredCustomStoryQueryData,
	getStoredCustomStoryQueryDataByStoryId,
} from './custom-story';
import { getUnattendedCustomStoryStateByStoryId } from './custom-story-state';
import { emailService } from './email';
import { hasFeature, LICENSE_FEATURES } from './license.service';
import { readClassicStoryImages, readStoryImagesShownByStory } from './story-image';
import { readClassicStoryMapBoundaries, readStoryMapBoundary } from './story-map-boundary';
import { hasUserGroupFeature } from './user-group-feature-access.service';

const INVALID_CODE_MESSAGE = 'That code is not valid. Ask for a new one if it has expired.';

export type GuestStoryView = {
	verified: true;
	storyId: string;
	title: string;
	format: StoryFormat;
	code: string;
	queryData: StoryQueryDataMap | null;
	mapBoundaries: Record<string, StoryMapBoundary>;
	theme: StoryThemePair | null;
	dateFormat: DateFormatSettings;
};

export type StoryGuestInviter = { id: string; projectId: string };

/** Who a guest link or a public link lets see one story, without a nao account. */
export type StoryGuestViewer = { storyId: string; projectId: string };

/**
 * Inviting by email is an Enterprise group feature an admin turns on; email and no row restrictions are the
 * project-side requirements.
 */
export async function canInviteStoryGuests(inviter: StoryGuestInviter): Promise<boolean> {
	return (
		emailService.isEnabled() &&
		(await isGuestInviteLicensed(inviter.projectId)) &&
		(await groupsGrantGuestSharing(inviter)) &&
		(await projectAllowsStoryGuests(inviter.projectId))
	);
}

export async function assertCanInviteStoryGuests(inviter: StoryGuestInviter): Promise<void> {
	if (!(await isGuestInviteLicensed(inviter.projectId))) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Inviting people outside nao by email requires an Enterprise license.',
		});
	}
	if (!(await groupsGrantGuestSharing(inviter))) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Guest sharing is not enabled for your user group.',
		});
	}
	assertEmailSetUp();
}

/** Outsiders read rows saved with the owner's access, so no warehouse row or column may be restricted. */
export async function projectAllowsStoryGuests(projectId: string): Promise<boolean> {
	const [rowSecurity, columnSecurity] = await Promise.all([
		userGroupQueries.getProjectRowSecurity(projectId),
		userGroupQueries.getProjectColumnSecurity(projectId),
	]);
	return rowSecurity.tables.length === 0 && columnSecurity.tables.length === 0;
}

export async function assertProjectAllowsStoryGuests(projectId: string): Promise<void> {
	if (!(await projectAllowsStoryGuests(projectId))) {
		throw new TRPCError({
			code: 'PRECONDITION_FAILED',
			message:
				'This project restricts warehouse rows or columns, so stories cannot be shared with people outside nao.',
		});
	}
}

export async function sendStoryGuestInvites(
	guests: Array<{ id: string; email: string }>,
	share: { sharerName: string; storyTitle: string },
): Promise<Array<{ id: string; email: string }>> {
	if (guests.length === 0) {
		return [];
	}
	assertEmailSetUp();
	const origin = env.BETTER_AUTH_URL.replace(/\/$/, '');
	const failed: Array<{ id: string; email: string }> = [];
	for (const guest of guests) {
		try {
			await emailService.sendEmail(
				guest.email,
				await buildStoryGuestInviteEmail(guest, {
					sharerName: share.sharerName,
					itemTitle: share.storyTitle,
					itemUrl: `${origin}${storyGuestPath(guest.id)}`,
				}),
				{ throwOnError: true },
			);
		} catch {
			failed.push(guest);
		}
	}
	return failed;
}

export async function requestStoryGuestCode(guestId: string, clientIp: string): Promise<void> {
	consumeRateLimit('guest-otp-request-ip', clientIp);
	consumeRateLimit('guest-otp-request', guestId);
	if (!emailService.isEnabled()) {
		throw new TRPCError({
			code: 'PRECONDITION_FAILED',
			message: 'Email is not available. Ask the person who shared this story to send the link again later.',
		});
	}
	const guest = await getAvailableGuest(guestId);
	if (!guest) {
		return;
	}
	const code = generateStoryGuestCode();
	const codeHash = hashStoryGuestCode(guestId, code);
	const stored = await sharedStoryQueries.replaceSharedStoryGuestChallenge(guestId, {
		codeHash,
		expiresAt: new Date(Date.now() + STORY_GUEST_CODE_TTL_MS),
		resendAfterMs: STORY_GUEST_CODE_RESEND_AFTER_MS,
	});
	if (!stored) {
		return;
	}
	try {
		await emailService.sendEmail(guest.email, await buildStoryGuestCodeEmail(guest, code), { throwOnError: true });
	} catch (error) {
		await sharedStoryQueries.deleteSharedStoryGuestChallenge(guestId, codeHash);
		throw error;
	}
}

export async function verifyStoryGuestCode(
	guestId: string,
	code: string,
	clientIp: string,
): Promise<{ cookie: string }> {
	consumeRateLimit('guest-otp-verify-ip', clientIp);
	consumeRateLimit('guest-otp-verify', guestId);
	if (!(await getAvailableGuest(guestId))) {
		throw invalidCode();
	}
	const challenge = await sharedStoryQueries.incrementSharedStoryGuestChallengeAttempts(guestId);
	if (!challenge) {
		throw invalidCode();
	}
	if (challenge.expiresAt.getTime() <= Date.now() || challenge.attemptCount > STORY_GUEST_CODE_MAX_ATTEMPTS) {
		await sharedStoryQueries.deleteSharedStoryGuestChallenge(guestId, challenge.codeHash);
		throw invalidCode();
	}
	if (
		!storyGuestCodesMatch(challenge.codeHash, hashStoryGuestCode(guestId, code)) ||
		!(await sharedStoryQueries.deleteSharedStoryGuestChallenge(guestId, challenge.codeHash))
	) {
		throw invalidCode();
	}
	return {
		cookie: serializeStoryGuestCookie(guestId, generateStoryGuestToken(guestId), {
			secure: isSecureStoryGuestCookie(env.BETTER_AUTH_URL),
		}),
	};
}

export async function getStoryGuestView(
	guestId: string,
	cookies: Record<string, string>,
): Promise<{ verified: false } | GuestStoryView> {
	const guest = await getAvailableGuest(guestId);
	if (!guest) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	const token = readStoryGuestToken(cookies, guestId);
	if (!token || !verifyStoryGuestToken(token, guestId)) {
		return { verified: false };
	}
	return loadGuestStoryView(guest);
}

/** A public link needs no code: anyone holding it sees the story like a verified guest. */
export async function getPublicStoryView(publicToken: string): Promise<GuestStoryView> {
	return loadGuestStoryView(await requirePublicStoryViewer(publicToken));
}

export async function requireVerifiedStoryGuest(
	guestId: string,
	cookies: Record<string, string>,
): Promise<StoryGuestViewer> {
	const guest = await getAvailableGuest(guestId);
	if (!guest) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	const token = readStoryGuestToken(cookies, guestId);
	if (!token || !verifyStoryGuestToken(token, guestId)) {
		throw new TRPCError({ code: 'UNAUTHORIZED', message: 'This link is no longer valid.' });
	}
	return guest;
}

/** A public link works while its story is unarchived, its project active and no warehouse row or column restricted. */
export async function requirePublicStoryViewer(publicToken: string): Promise<StoryGuestViewer> {
	const target = await storyPublicLinkQueries.findStoryPublicLinkTarget(publicToken);
	if (
		!target ||
		(await projectQueries.isProjectDeactivated(target.projectId)) ||
		!(await projectAllowsStoryGuests(target.projectId))
	) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	return target;
}

/**
 * Only the latest version: an older one can still name a chart the owner removed before sharing. A refresh failure
 * quotes the warehouse error, with its SQL and table names, so it stays inside nao.
 */
export async function getGuestCustomVersion(guest: StoryGuestViewer) {
	const target = await requireGuestCustomStory(guest.storyId);
	const version = target.chatId
		? await getCustomStoryVersion(target.chatId, target.slug)
		: await getStandaloneCustomStoryVersion(target.storyId);
	return { ...version, lastRefreshFailure: null };
}

/**
 * A guest sees the rows the owner saved, whatever filters or parameters the story sends, and never starts a query or a
 * refresh: it would run with the owner's access, as a guest has none in nao, and anyone holding a public link could
 * spend warehouse time. A live story on a schedule stays fresh through its background refresh.
 */
export async function getGuestCustomStoryQueryData(guest: StoryGuestViewer, queryId: string) {
	await requireGuestCustomStory(guest.storyId);
	return getStoredCustomStoryQueryData(guest.storyId, queryId);
}

export async function getGuestCustomStoryNarratives(guest: StoryGuestViewer) {
	await requireGuestCustomStory(guest.storyId);
	return getStoredCustomStoryNarrativesByStoryId(guest.storyId);
}

export function getGuestCustomStoryChartPlugins(guest: StoryGuestViewer) {
	return readStoryChartPluginSources(guest.storyId);
}

/** A classic story's images are checked against the markdown of its latest version, the only one a guest is shown. */
export async function getGuestStoryImages(guest: StoryGuestViewer, sources: string[]) {
	const version = await storyQueries.getLatestVersionByStoryId(guest.storyId);
	if (!version) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	return readClassicStoryImages({ id: guest.storyId, projectId: guest.projectId, code: version.code }, sources);
}

/** Images are checked against the saved rows the guest is served. */
export async function getGuestCustomStoryImages(guest: StoryGuestViewer, sources: string[]) {
	const version = await getGuestCustomVersion(guest);
	return readStoryImagesShownByStory(
		{
			id: guest.storyId,
			projectId: guest.projectId,
			app: version.app,
			loadQueries: () => getStoredCustomStoryQueryDataByStoryId(guest.storyId, version.queryIds),
		},
		sources,
	);
}

/** Only the boundary sets the story names, never another file uploaded to the project. */
export async function getGuestCustomStoryMapBoundary(guest: StoryGuestViewer, key: string) {
	await requireGuestCustomStory(guest.storyId);
	const sources = await readLatestVersionSources(guest.storyId);
	return storyNamesMapBoundary(sources, key) ? readStoryMapBoundary(guest.storyId, key) : null;
}

export async function getGuestCustomStoryState(guest: StoryGuestViewer) {
	await requireGuestCustomStory(guest.storyId);
	return getUnattendedCustomStoryStateByStoryId(guest.storyId);
}

function invalidCode(): TRPCError {
	return new TRPCError({ code: 'UNAUTHORIZED', message: INVALID_CODE_MESSAGE });
}

async function requireGuestCustomStory(storyId: string) {
	const [story, ownerId] = await Promise.all([
		storyQueries.getStoryById(storyId),
		storyQueries.getStoryOwnerId(storyId),
	]);
	if (!story || story.format !== 'custom' || !ownerId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	return { storyId: story.id, chatId: story.chatId, slug: story.slug };
}

async function readLatestVersionSources(storyId: string): Promise<string[]> {
	const version = await storyQueries.getLatestVersionByStoryId(storyId);
	if (!version) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	return (await storyFileQueries.listVersionFiles(version.id)).map((file) => file.content);
}

async function loadGuestStoryContent(storyId: string) {
	const [story, version, ownerId, theme] = await Promise.all([
		storyQueries.getStoryById(storyId),
		storyQueries.getLatestVersionByStoryId(storyId),
		storyQueries.getStoryOwnerId(storyId),
		getActiveThemeForStory(storyId),
	]);
	if (!story || !version || !ownerId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	const format = story.format ?? 'classic';
	if (format === 'custom') {
		return { storyId, title: version.title, format, code: '', queryData: null, mapBoundaries: {}, theme };
	}
	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(storyId));
	if (!projectId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'This link is no longer valid.' });
	}
	const storyData = await loadStoryVersionData(version, projectId, ownerId, { deferRefresh: true });
	return {
		storyId,
		title: version.title,
		format,
		code: storyData.code,
		queryData: storyData.queryData,
		mapBoundaries: await readClassicStoryMapBoundaries(storyId, storyData.code),
		theme,
	};
}

function assertEmailSetUp(): void {
	if (!emailService.isEnabled()) {
		throw new TRPCError({
			code: 'PRECONDITION_FAILED',
			message: 'Set up email before sharing a story with people outside nao.',
		});
	}
}

/**
 * A guest link works while its invite stands, its story is unarchived, the project is active and no warehouse row or
 * column is restricted.
 */
async function getAvailableGuest(guestId: string) {
	const guest = await sharedStoryQueries.getSharedStoryGuest(guestId);
	if (
		!guest ||
		(await projectQueries.isProjectDeactivated(guest.projectId)) ||
		!(await isGuestInviteLicensed(guest.projectId)) ||
		!(await projectAllowsStoryGuests(guest.projectId))
	) {
		return null;
	}
	return guest;
}

async function loadGuestStoryView(viewer: StoryGuestViewer): Promise<GuestStoryView> {
	const [content, displaySettings] = await Promise.all([
		loadGuestStoryContent(viewer.storyId),
		projectQueries.getDisplaySettings(viewer.projectId),
	]);
	return {
		verified: true,
		...content,
		dateFormat: displaySettings.dateFormat ?? { ...DEFAULT_DATE_FORMAT_SETTINGS },
	};
}

function groupsGrantGuestSharing(inviter: StoryGuestInviter): Promise<boolean> {
	return hasUserGroupFeature(inviter.projectId, inviter.id, 'storyGuestSharing');
}

function isGuestInviteLicensed(projectId: string): Promise<boolean> {
	return hasFeature(LICENSE_FEATURES.rowLevelSecurity, { projectId });
}
