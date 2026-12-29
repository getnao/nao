import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	sendDirectMessageByEmail: vi.fn(),
	createNotification: vi.fn(),
	unsubscribed: new Set<string>(),
}));

vi.mock('../../src/services/slack', () => ({
	slackService: { sendDirectMessageByEmail: mocks.sendDirectMessageByEmail },
}));
vi.mock('../../src/services/email', () => ({ emailService: { isEnabled: () => false } }));
vi.mock('../../src/services/branding.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/branding.service')>()),
	getAppName: async () => 'nao',
}));
vi.mock('../../src/services/notification-unsubscribe', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/notification-unsubscribe')>()),
	resolveUnsubscribeScope: () => null,
	buildUnsubscribeUrl: () => '',
}));
vi.mock('../../src/queries/notification.queries', () => ({ createNotification: mocks.createNotification }));
vi.mock('../../src/queries/notification-unsubscribe.queries', () => ({
	isUnsubscribed: async (_userId: string, scope: string) => mocks.unsubscribed.has(scope),
}));

import { notificationChannels } from '../../src/services/notification-channels';

const slackChannel = notificationChannels.find((channel) => channel.id === 'slack')!;
const inAppChannel = notificationChannels.find((channel) => channel.id === 'in_app')!;
const RECIPIENT = { id: 'user-1', name: 'Ada', email: 'ada@example.com' };

describe('slack notification channel', () => {
	beforeEach(() => {
		mocks.sendDirectMessageByEmail.mockReset().mockResolvedValue(undefined);
		mocks.unsubscribed.clear();
	});

	it('sends the table as Markdown below the body, which Slack shows as a native table', async () => {
		await slackChannel.deliver(RECIPIENT, {
			category: 'test_run',
			projectId: 'project-1',
			title: 'Scheduled tests: 1 of 1 failed',
			body: 'Failed: stars',
			table: { headers: ['Test', 'Why'], rows: [['stars', 'a | b\nc']] },
		});

		expect(mocks.sendDirectMessageByEmail.mock.calls[0][2]).toBe(
			[
				'*Scheduled tests: 1 of 1 failed*',
				'Failed: stars',
				'',
				'| Test | Why |',
				'| --- | --- |',
				'| stars | a \\| b c |',
			].join('\n'),
		);
	});

	it.each([
		{ status: 'failed', mutedScope: 'slack:category:story_health', isSent: false },
		{ status: 'failed', mutedScope: 'slack:category:story_refresh', isSent: true },
		{ status: 'refreshed', mutedScope: 'slack:category:story_health', isSent: true },
		{ status: 'refreshed', mutedScope: 'slack:category:story_refresh', isSent: false },
	])('sends a $status refresh with $mutedScope muted: $isSent', async ({ status, mutedScope, isSent }) => {
		mocks.unsubscribed.add(mutedScope);

		await slackChannel.deliver(RECIPIENT, {
			category: 'story_refresh',
			projectId: 'project-1',
			title: 'Orders',
			payload: { kind: 'story_refresh', storyId: 'story-1', status },
		});

		expect(mocks.sendDirectMessageByEmail).toHaveBeenCalledTimes(isSent ? 1 : 0);
	});
});

describe('in-app notification channel', () => {
	beforeEach(() => {
		mocks.createNotification.mockReset().mockResolvedValue(undefined);
		mocks.unsubscribed.clear();
	});

	it.each([
		{ status: 'failed', isKept: true },
		{ status: 'refreshed', isKept: false },
	])('keeps a $status refresh in the Inbox when refreshes are muted there: $isKept', async ({ status, isKept }) => {
		mocks.unsubscribed.add('in_app:category:story_refresh');

		await inAppChannel.deliver(RECIPIENT, {
			category: 'story_refresh',
			projectId: 'project-1',
			title: 'Orders',
			payload: { kind: 'story_refresh', storyId: 'story-1', status },
		});

		expect(mocks.createNotification).toHaveBeenCalledTimes(isKept ? 1 : 0);
	});
});
