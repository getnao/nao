import { redactSecrets } from '@nao/shared/secret-redaction';
import type { LlmSelectedModel } from '@nao/shared/types';

import { storyAutoFixAgent } from '../agents/profiles/story-auto-fix';
import type { DBScheduledJob, DBStory } from '../db/abstractSchema';
import * as chatQueries from '../queries/chat.queries';
import * as scheduledJobQueries from '../queries/scheduled-job.queries';
import * as storyQueries from '../queries/story.queries';
import { agentService } from '../services/agent';
import { agentStreamService } from '../services/agent-stream';
import { ensureStoryChat } from '../services/editable-story';
import { mcpService } from '../services/mcp';
import { notifyStoryAutoFix } from '../services/notification.service';
import { DeferJobError } from '../services/scheduler.service';
import { skillService } from '../services/skill';
import { refreshStoryManually, type StoryAutoFixTrigger } from '../services/story-refresh.service';
import { describeError } from '../utils/logger';

const BUSY_CHAT_WAIT_MS = 30 * 60_000;
const BUSY_CHAT_RETRY_MS = 60_000;
const INTERRUPTED_SUMMARY =
	'nao was interrupted by a server restart before it finished. Check the story versions for anything it saved.';

type StoryAutoFixJobPayload = {
	storyId?: string;
	errorMessage?: string;
	trigger?: StoryAutoFixTrigger;
	/** The story's `autoFixAttemptedAt` when queued: a job of an ended failure streak must not run in the next one. */
	attemptedAt?: number;
	/** Saved when the agent starts: a job reclaimed after a restart runs again whatever its `maxAttempts`. */
	versionBeforeAgent?: number;
};

interface StoryOwner {
	projectId: string;
	ownerId: string;
}

interface FixReport {
	errorMessage: string;
	trigger: StoryAutoFixTrigger;
	versionBefore: number;
	summary: string;
}

export async function storyAutoFixHandler(payload: StoryAutoFixJobPayload, job?: DBScheduledJob): Promise<void> {
	if (!payload.storyId || !payload.errorMessage) {
		throw new Error('storyId and errorMessage are required.');
	}
	const errorMessage = redactSecrets(payload.errorMessage);
	const failure = { errorMessage, trigger: payload.trigger ?? 'schedule' };
	if (payload.versionBeforeAgent !== undefined) {
		await reportInterruptedFix(payload.storyId, {
			...failure,
			versionBefore: payload.versionBeforeAgent,
			summary: INTERRUPTED_SUMMARY,
		});
		return;
	}
	await runStoryAutoFix(payload.storyId, payload.attemptedAt, failure, job, (versionBefore) =>
		saveAgentStarted(job, payload, versionBefore),
	);
}

/**
 * Asks the agent to fix the story in its own chat, refreshes once when it saved a new version, then tells the owner.
 * While the owner's chat is busy, the job is deferred rather than waited on, so it does not hold other scheduled work.
 */
async function runStoryAutoFix(
	storyId: string,
	attemptedAt: number | undefined,
	failure: Pick<FixReport, 'errorMessage' | 'trigger'>,
	job: DBScheduledJob | undefined,
	saveAgentStart: (versionBefore: number) => Promise<void>,
): Promise<void> {
	const story = await storyQueries.getStoryById(storyId);
	if (
		!story?.autoFixRefreshFailures ||
		!story.isLive ||
		story.archivedAt ||
		attemptedAt === undefined ||
		story.autoFixAttemptedAt?.getTime() !== attemptedAt
	) {
		return;
	}
	const owner = await resolveStoryOwner(story);
	let versionBefore = await latestVersionNumber(story.id);

	let summary: string;
	try {
		const chatId = await prepareStoryChat(story, owner, job);
		const model = await agentService.assertRunAvailable(owner.projectId, undefined, owner.ownerId);
		versionBefore = await latestVersionNumber(story.id);
		await saveAgentStart(versionBefore);
		summary = await runFixAgent(owner, { chatId, model, prompt: buildFixPrompt(story, failure) });
	} catch (error) {
		if (error instanceof DeferJobError) {
			throw error;
		}
		summary = `nao could not look into it: ${describeError(error)}`;
	}
	await reportFix(story, owner, { ...failure, versionBefore, summary });
}

/** The agent of a reclaimed job already ran, so the owner still learns what it changed instead of paying for another run. */
async function reportInterruptedFix(storyId: string, report: FixReport): Promise<void> {
	const story = await storyQueries.getStoryById(storyId);
	if (!story) {
		return;
	}
	await reportFix(story, await resolveStoryOwner(story), report);
}

async function reportFix(story: DBStory, owner: StoryOwner, report: FixReport): Promise<void> {
	const savedNewVersion = (await latestVersionNumber(story.id)) > report.versionBefore;
	await notifyStoryAutoFix({
		...owner,
		storyId: story.id,
		storyTitle: story.title,
		errorMessage: report.errorMessage,
		trigger: report.trigger,
		outcome: savedNewVersion ? await verifyFix(story.id, owner) : 'not_fixed',
		summary: report.summary,
	});
}

async function saveAgentStarted(
	job: DBScheduledJob | undefined,
	payload: StoryAutoFixJobPayload,
	versionBeforeAgent: number,
): Promise<void> {
	if (job) {
		await scheduledJobQueries.updateJobPayload(job.id, { ...payload, versionBeforeAgent });
	}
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

/** Creating an agent stops the one already running in the chat, which may be answering the owner. */
async function prepareStoryChat(story: DBStory, owner: StoryOwner, job: DBScheduledJob | undefined): Promise<string> {
	const chatId = await ensureStoryChat(story, { chatId: '', userId: owner.ownerId, projectId: owner.projectId });
	await mcpService.initializeMcpState(owner.projectId);
	await skillService.initializeSkills(owner.projectId);
	if (agentService.get(chatId) || (await agentStreamService.isRunningElsewhere(chatId))) {
		throw busyChatError(job);
	}
	return chatId;
}

function busyChatError(job: DBScheduledJob | undefined): Error {
	if (job && Date.now() - job.createdAt.getTime() < BUSY_CHAT_WAIT_MS) {
		return new DeferJobError(new Date(Date.now() + BUSY_CHAT_RETRY_MS));
	}
	return new Error(`its chat stayed busy with another answer for ${BUSY_CHAT_WAIT_MS / 60_000} minutes.`);
}

async function runFixAgent(
	owner: StoryOwner,
	{ chatId, model, prompt }: { chatId: string; model: LlmSelectedModel; prompt: string },
): Promise<string> {
	await chatQueries.upsertMessage({
		role: 'user',
		parts: [{ type: 'text', text: prompt }],
		chatId,
		senderUserId: owner.ownerId,
		source: storyAutoFixAgent.source,
	});
	const [chat] = await chatQueries.getChat(chatId);
	if (!chat) {
		throw new Error(`Chat ${chatId} for the automatic story fix was not found.`);
	}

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
			trigger: 'system',
		});
		return 'fixed';
	} catch {
		return 'still_failing';
	}
}

function buildFixPrompt(
	story: DBStory,
	{ errorMessage, trigger }: Pick<FixReport, 'errorMessage' | 'trigger'>,
): string {
	return [
		`The ${trigger === 'manual' ? 'manual' : 'scheduled'} refresh of the live story "${story.title}" (id "${story.id}") failed with this error:`,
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
