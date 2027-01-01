import type { FeedbackVote, RunOutcome } from '@nao/shared/types';

export const AUTOMATION_RUN_STATUSES = ['running', 'completed', 'failed', 'cancelled'] as const;

export type AutomationRunStatus = (typeof AUTOMATION_RUN_STATUSES)[number];

/** What started an automation run. Runs from before triggers were recorded have none. */
export const AUTOMATION_RUN_TRIGGERS = [
	'schedule',
	'manual',
	'webhook',
	'feedback',
	'test_run',
	'recommendation_run',
] as const;

export type AutomationRunTrigger = (typeof AUTOMATION_RUN_TRIGGERS)[number];

export type AutomationIntegrationConfig = {
	email?: {
		enabled: boolean;
		recipients: string[];
		subject?: string;
	};
	slack?: {
		enabled: boolean;
		channelId: string;
	};
	github?: {
		enabled: boolean;
		repositories: string[];
		actions?: {
			createIssue?: boolean;
			createPullRequest?: boolean;
			addComment?: boolean;
		};
	};
};

export type AutomationIntegrationResult = {
	type: 'email' | 'slack' | 'github';
	label: string;
	ok: boolean;
	message?: string;
	url?: string;
	destination?: string;
};

type FeedbackTriggerEventBase = {
	kind: 'feedback';
	vote: FeedbackVote;
	explanation: string | null;
	/** Null when the vote came from a messaging integration that does not identify the voter. */
	submitter: { name: string; email: string } | null;
	url: string;
};

export type ChatFeedbackTriggerEvent = FeedbackTriggerEventBase & {
	source: 'chat';
	chatTitle: string | null;
	question: string | null;
	answer: string | null;
};

export type StoryFeedbackTriggerEvent = FeedbackTriggerEventBase & {
	source: 'story';
	storyTitle: string;
};

export type FeedbackTriggerEvent = ChatFeedbackTriggerEvent | StoryFeedbackTriggerEvent;

export type TestRunTriggerEvent = {
	kind: 'test_run';
	outcome: RunOutcome;
	/** Why the run stopped before its tests finished, when it did. */
	errorMessage: string | null;
	passedAttempts: number;
	totalAttempts: number;
	failedTests: string[];
	url: string;
};

export type RecommendationRunTriggerEvent = {
	kind: 'recommendation_run';
	outcome: RunOutcome;
	errorMessage: string | null;
	newRecommendations: { title: string; summary: string; impactScore: number; url: string }[];
	updatedCount: number;
	resolvedCount: number;
	url: string;
};

export type RunTriggerEvent = TestRunTriggerEvent | RecommendationRunTriggerEvent;

/** The event that started an automation run, when it was not a schedule, webhook or manual run. */
export type AutomationTriggerEvent = FeedbackTriggerEvent | RunTriggerEvent;
