import { redactSecrets } from '@nao/shared/secret-redaction';

import { storyAutoFixAgent } from '../agents/profiles/story-auto-fix';
import type { DBScheduledJob, DBStory } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import * as storyQueries from '../queries/story.queries';
import { agentService } from '../services/agent';
import { ensureStoryChat } from '../services/editable-story';
import { mcpService } from '../services/mcp';
import { notifyStoryAutoFix } from '../services/notification.service';
import { skillService } from '../services/skill';
import { refreshStoryManually } from '../services/story-refresh.service';
import { describeError } from '../utils/logger';

type StoryAutoFixJobPayload = {
	storyId?: string;
	errorMessage?: string;
};

interface StoryOwner {
	projectId: string;
	ownerId: string;
}

export async function storyAutoFixHandler(payload: StoryAutoFixJobPayload, _job?: DBScheduledJob): Promise<void> {
	if (!payload.storyId || !payload.errorMessage) {
		throw new Error('storyId and errorMessage are required.');
	}
	await runStoryAutoFix(payload.storyId, redactSecrets(payload.errorMessage));
}

/**
 * Asks the agent to fix the story in its own chat, refreshes once when it saved a new version,
 * then tells the owner. Never throws once the agent ran, so a retry cannot spend credits twice.
 */
async function runStoryAutoFix(storyId: string, errorMessage: string): Promise<void> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story?.autoFixRefreshFailures || !story.isLive || story.archivedAt) {
		return;
	}
	const owner = await resolveStoryOwner(story);
	const versionBefore = await latestVersionNumber(story.id);

	let summary: string;
	try {
		summary = await runFixAgent(story, owner, errorMessage);
	} catch (error) {
		summary = `nao could not look into it: ${describeError(error)}`;
	}

	const savedNewVersion = (await latestVersionNumber(story.id)) > versionBefore;
	await notifyStoryAutoFix({
		...owner,
		storyId: story.id,
		storyTitle: story.title,
		errorMessage,
		outcome: savedNewVersion ? await verifyFix(story.id, owner) : 'not_fixed',
		summary,
	});
}

async function resolveStoryOwner(story: DBStory): Promise<StoryOwner> {
	const projectId = story.projectId ?? (await storyQueries.getStoryProjectId(story.id));
	const ownerId = story.userId ?? (await storyQueries.getStoryOwnerId(story.id));
	if (!projectId || !ownerId) {
		throw new Error(`Story ${story.id} is missing project or user ownership; cannot fix it.`);
	}
	return { projectId, ownerId };
}

async function latestVersionNumber(storyId: string): Promise<number> {
	return (await storyQueries.getLatestVersionByStoryId(storyId))?.version ?? 0;
}

async function runFixAgent(story: DBStory, owner: StoryOwner, errorMessage: string): Promise<string> {
	const model = await agentService.assertRunAvailable(owner.projectId, undefined, owner.ownerId);
	const chatId = await ensureStoryChat(story, { chatId: '', userId: owner.ownerId, projectId: owner.projectId });
	await chatQueries.upsertMessage({
		role: 'user',
		parts: [{ type: 'text', text: buildFixPrompt(story, errorMessage) }],
		chatId,
		senderUserId: owner.ownerId,
		source: storyAutoFixAgent.source,
	});
	const [chat] = await chatQueries.getChat(chatId);
	if (!chat) {
		throw new Error(`Chat ${chatId} of story ${story.id} not found.`);
	}

	await mcpService.initializeMcpState(owner.projectId);
	await skillService.initializeSkills(owner.projectId);
	const agent = await agentService.create(
		{ ...chat, userId: owner.ownerId, projectId: owner.projectId },
		model,
		storyAutoFixAgent,
		{ billingAccessVerifiedProjectId: owner.projectId, isBudgetChecked: true },
	);
	const result = await agent.streamToCompletion(chat.messages);
	return result.text.trim() || 'nao finished without a summary.';
}

async function verifyFix(storyId: string, owner: StoryOwner): Promise<'fixed' | 'still_failing'> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		return 'still_failing';
	}
	try {
		await refreshStoryManually(story, {
			actorUserId: owner.ownerId,
			billingAccessVerifiedProjectId: owner.projectId,
			notifyFailure: false,
		});
		return 'fixed';
	} catch {
		return 'still_failing';
	}
}

function buildFixPrompt(story: DBStory, errorMessage: string): string {
	return [
		`The scheduled refresh of the live story "${story.title}" (id "${story.id}") failed with this error:`,
		errorMessage,
		'',
		'Nobody is watching this run. Fix the story yourself:',
		'1. Find the cause: run the failing query, check the tables and columns it uses, and check the story.',
		'2. If the story is at fault (a renamed column, a broken query, a chart reading a missing column), fix it and save a new version. Check it before you finish.',
		'3. If the cause is outside the story (the warehouse is down, credentials expired, a permission is missing), change nothing.',
		'',
		'End with a short summary for the story owner: what failed, why, and what you changed or what they should do.',
	].join('\n');
}
