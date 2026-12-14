import type { FeedbackVote, UserRole } from '@nao/shared/types';

import type { AutomationWithSchedule } from '../queries/automation.queries';
import * as feedbackQueries from '../queries/feedback.queries';
import * as projectQueries from '../queries/project.queries';
import * as storyQueries from '../queries/story.queries';
import * as userQueries from '../queries/user.queries';
import type { FeedbackTriggerEvent } from '../types/automation';
import { storyPath } from '../utils/story-links';
import {
	canRoleReceiveContextEvents,
	runWhenAutomationsEnabled,
	startEventTriggeredAutomations,
	toAbsoluteUrl,
} from './automation-event-triggers.service';

type ChatFeedbackInput = {
	messageId: string;
	/** The user who voted, when the caller has verified who it is. */
	submitterId?: string;
	vote: FeedbackVote;
	explanation?: string | null;
};

type StoryFeedbackInput = {
	projectId: string;
	story: { id: string; title: string };
	submitterId: string;
	vote: FeedbackVote;
	explanation?: string | null;
};

/** Starts every automation of the chat's project whose feedback trigger matches this vote on a chat answer. */
export async function triggerChatFeedbackAutomations(input: ChatFeedbackInput): Promise<void> {
	await runWhenAutomationsEnabled('feedback', async () => {
		const context = await feedbackQueries.getRatedMessageContext(input.messageId);
		if (!context) {
			return;
		}
		await triggerMatchingAutomations(
			context.projectId,
			{
				kind: 'feedback',
				source: 'chat',
				vote: input.vote,
				explanation: normalizeExplanation(input.explanation),
				submitter: input.submitterId ? await getSubmitter(input.submitterId) : null,
				url: toAbsoluteUrl(`/settings/usage/replay/${context.chatId}`),
				chatTitle: context.chatTitle || null,
				question: context.question,
				answer: context.answer,
			},
			(automation) => canOwnerReceiveChatFeedback(context.projectId, automation.userId),
		);
	});
}

/** Starts every automation of the story's project whose feedback trigger matches this vote on a story. */
export async function triggerStoryFeedbackAutomations(input: StoryFeedbackInput): Promise<void> {
	await runWhenAutomationsEnabled('feedback', async () => {
		await triggerMatchingAutomations(
			input.projectId,
			{
				kind: 'feedback',
				source: 'story',
				vote: input.vote,
				explanation: normalizeExplanation(input.explanation),
				submitter: await getSubmitter(input.submitterId),
				url: toAbsoluteUrl(storyPath(input.story.id)),
				storyTitle: input.story.title,
			},
			(automation) => canOwnerReceiveStoryFeedback(input.projectId, input.story.id, automation.userId),
		);
	});
}

/** Chat feedback exposes other users' conversations, so only roles that can open chat replays receive it. */
export function canRoleReceiveChatFeedback(role: UserRole | null): boolean {
	return canRoleReceiveContextEvents(role);
}

async function triggerMatchingAutomations(
	projectId: string,
	event: FeedbackTriggerEvent,
	canOwnerReceive: (automation: AutomationWithSchedule) => Promise<boolean>,
): Promise<void> {
	await startEventTriggeredAutomations({
		projectId,
		eventType: 'feedback',
		event,
		matches: (automation) => matchesFeedbackTrigger(automation, event),
		canOwnerReceive,
	});
}

function matchesFeedbackTrigger(automation: AutomationWithSchedule, event: FeedbackTriggerEvent): boolean {
	const trigger = automation.eventTriggers.feedback;
	return Boolean(trigger?.sources.includes(event.source) && trigger.votes.includes(event.vote));
}

async function canOwnerReceiveChatFeedback(projectId: string, ownerId: string): Promise<boolean> {
	const role = await projectQueries.getUserRoleInProject(projectId, ownerId);
	return canRoleReceiveChatFeedback(role);
}

async function canOwnerReceiveStoryFeedback(projectId: string, storyId: string, ownerId: string): Promise<boolean> {
	const role = await projectQueries.getUserRoleInProject(projectId, ownerId);
	if (!role || role === 'viewer') {
		return false;
	}
	return storyQueries.canUserAccessStory(storyId, ownerId);
}

async function getSubmitter(userId: string): Promise<FeedbackTriggerEvent['submitter']> {
	const user = await userQueries.getUser({ id: userId });
	return user ? { name: user.name, email: user.email } : null;
}

function normalizeExplanation(explanation: string | null | undefined): string | null {
	return explanation?.trim() || null;
}
