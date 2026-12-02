import { NAO_EVENT_TYPES } from '@nao/shared/types';
import type {
	AutomationEventTriggers,
	AutomationFeedbackTrigger,
	AutomationRunOutcomeTrigger,
	NaoEventType,
} from '@nao/shared/types';

type AutomationTriggers = {
	cron: string;
	enabled: boolean;
	scheduleDescription?: string | null;
	webhookEnabled: boolean;
	eventTriggers: AutomationEventTriggers;
};

export const NAO_EVENT_LABELS: Record<NaoEventType, string> = {
	feedback: 'Feedback',
	test_run: 'Test run',
	recommendation_run: 'Recommendation run',
};

/** Scheduled automations are switched on and off by their schedule; others by their webhook and nao events. */
export function isAutomationActive(automation: AutomationTriggers): boolean {
	return automation.cron ? automation.enabled : automation.webhookEnabled || hasNaoEventTrigger(automation);
}

export function hasNaoEventTrigger(automation: Pick<AutomationTriggers, 'eventTriggers'>): boolean {
	return getEnabledNaoEvents(automation.eventTriggers).length > 0;
}

export function getEnabledNaoEvents(eventTriggers: AutomationEventTriggers): NaoEventType[] {
	return NAO_EVENT_TYPES.filter((eventType) => eventTriggers[eventType]?.enabled);
}

/**
 * Surfaces every configured trigger so a paused schedule is not mistaken for the automation having
 * no other trigger. A paused schedule stops all triggers, including the webhook and nao events.
 */
export function getAutomationTriggerLabel(automation: AutomationTriggers): string {
	const eventTriggers = getEventTriggerNames(automation);
	if (automation.cron) {
		return [automation.scheduleDescription || automation.cron, ...eventTriggers].join(' · ');
	}
	if (eventTriggers.length === 0) {
		return 'No active trigger';
	}
	return `Triggered by ${eventTriggers.join(' & ')}`;
}

export function describeNaoEventTrigger(eventType: NaoEventType, eventTriggers: AutomationEventTriggers): string {
	if (eventType === 'feedback') {
		const trigger = eventTriggers.feedback;
		return trigger?.enabled ? describeFeedbackTrigger(trigger) : 'Disabled';
	}
	const trigger = eventTriggers[eventType];
	return trigger?.enabled ? describeRunOutcomeTrigger(trigger) : 'Disabled';
}

export function describeNaoEventTriggers(eventTriggers: AutomationEventTriggers): string {
	const descriptions = getEnabledNaoEvents(eventTriggers).map(
		(eventType) => `${NAO_EVENT_LABELS[eventType]}: ${describeNaoEventTrigger(eventType, eventTriggers)}`,
	);
	return descriptions.length > 0 ? descriptions.join(' · ') : 'None';
}

function describeFeedbackTrigger(trigger: AutomationFeedbackTrigger): string {
	return `${describeFeedbackVotes(trigger)} on ${describeFeedbackSources(trigger)}`;
}

function describeRunOutcomeTrigger({ outcomes }: AutomationRunOutcomeTrigger): string {
	if (new Set(outcomes).size > 1) {
		return 'Any outcome';
	}
	return outcomes[0] === 'succeeded' ? 'Succeeded' : 'Failed';
}

function getEventTriggerNames(automation: AutomationTriggers): string[] {
	const webhook = automation.webhookEnabled ? ['webhook'] : [];
	const naoEvents = getEnabledNaoEvents(automation.eventTriggers).map((eventType) =>
		NAO_EVENT_LABELS[eventType].toLowerCase(),
	);
	return [...webhook, ...naoEvents];
}

function describeFeedbackVotes({ votes }: AutomationFeedbackTrigger): string {
	if (votes.length > 1) {
		return 'Any vote';
	}
	return votes[0] === 'up' ? 'Thumbs up' : 'Thumbs down';
}

function describeFeedbackSources({ sources }: AutomationFeedbackTrigger): string {
	if (sources.length > 1) {
		return 'chats & stories';
	}
	return sources[0] === 'chat' ? 'chats' : 'stories';
}
