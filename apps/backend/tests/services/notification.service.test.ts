import type { StoryProblemProgress } from '@nao/shared/types';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	deleteNotifications: vi.fn(),
	deletePendingNotifications: vi.fn(),
	deliver: vi.fn(),
	deliverEmail: vi.fn(),
	findStoryProblem: vi.fn(),
	listOpenStoryProblems: vi.fn(),
	getSharedStoryInfo: vi.fn(),
	getStoryById: vi.fn(),
	getStoryOwner: vi.fn(),
	getStoryOwnerId: vi.fn(),
	getStoryShareAccess: vi.fn(),
	listSharedStoryGuests: vi.fn(async () => []),
	getUser: vi.fn(),
	getUserName: vi.fn(),
	getUsersByIds: vi.fn(),
	getUserRoleInProject: vi.fn(),
	getChatReview: vi.fn(),
	isChatReviewPending: vi.fn(),
	listByProjectAndCategory: vi.fn(),
	listUsersWithProjectAccess: vi.fn(),
	updateNotification: vi.fn(),
}));

vi.mock('../../src/queries/user.queries', () => ({
	getUser: mocks.getUser,
	getUserName: mocks.getUserName,
	getUsersByIds: mocks.getUsersByIds,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getUserRoleInProject: mocks.getUserRoleInProject,
	listUsersWithProjectAccess: mocks.listUsersWithProjectAccess,
}));
vi.mock('../../src/queries/chat-review.queries', () => ({
	getChatReview: mocks.getChatReview,
	isChatReviewPending: mocks.isChatReviewPending,
}));
vi.mock('../../src/queries/shared-chat.queries', () => ({}));
vi.mock('../../src/queries/shared-story.queries', () => ({
	getSharedStoryInfo: mocks.getSharedStoryInfo,
	getStoryShareAccess: mocks.getStoryShareAccess,
	listSharedStoryGuests: mocks.listSharedStoryGuests,
}));
vi.mock('../../src/queries/notification.queries', () => ({
	deleteNotifications: mocks.deleteNotifications,
	deletePendingNotifications: mocks.deletePendingNotifications,
	findStoryProblem: mocks.findStoryProblem,
	listByProjectAndCategory: mocks.listByProjectAndCategory,
	listOpenStoryProblems: mocks.listOpenStoryProblems,
	updateNotification: mocks.updateNotification,
}));
vi.mock('../../src/queries/story.queries', () => ({
	getStoryById: mocks.getStoryById,
	getStoryOwner: mocks.getStoryOwner,
	getStoryOwnerId: mocks.getStoryOwnerId,
}));
vi.mock('../../src/services/story-recipients', () => ({}));
vi.mock('../../src/services/notification-channels', () => ({
	notificationChannels: [
		{ id: 'in_app', isEnabled: () => true, deliver: mocks.deliver },
		{ id: 'email', isEnabled: () => true, deliver: mocks.deliverEmail },
	],
}));

import {
	describeStoryAudience,
	notifyChatReviewDecided,
	notifyChatReviewRequested,
	notifyOwnerOfSharingChange,
	notifyRowSecurityBypassDecided,
	notifyRowSecurityBypassRequested,
	notifyScheduledTestsFailed,
	notifyStoryAutoFix,
	notifyStoryRefreshFailed,
	resolveStoryProblem,
	withdrawChatReview,
	withdrawRowSecurityReviews,
} from '../../src/services/notification.service';

const RUN = {
	id: 'run-1',
	projectId: 'project-1',
	triggeredByUserId: 'user-1',
	status: 'completed' as const,
	errorMessage: null,
	passedAttempts: 2,
	totalAttempts: 4,
};

function result(
	testName: string,
	passed: boolean,
	details: { message?: string; errorMessage?: string; testPath?: string; reasoningEffort?: 'low' | 'high' } = {},
) {
	return {
		testPath: details.testPath ?? `${testName}.yml`,
		testName,
		llmProvider: 'openai',
		llmModelId: 'gpt-6-sol',
		reasoningEffort: details.reasoningEffort ?? null,
		passed,
		message: details.message ?? (passed ? 'match' : null),
		errorMessage: details.errorMessage ?? null,
	};
}

const PASSED_RESULTS = [result('revenue', true), result('stars', true)];

describe('notifyScheduledTestsFailed', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUser.mockResolvedValue({ id: 'user-1', name: 'Ada', email: 'ada@example.com' });
		mocks.deliver.mockResolvedValue(undefined);
	});

	it.each([
		{
			case: 'failed tests first, with why, then the passed ones',
			results: [
				result('orders', true),
				result('revenue', false, { message: 'values differ' }),
				result('revenue', true),
				result('stars', false, { message: 'row count: 3 vs 4' }),
			],
			title: 'Scheduled tests: 2 of 3 failed',
			body: 'Failed: revenue, stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['revenue', 'gpt-6-sol', '❌ Failed (1/2)', 'Other values than the reference SQL'],
					['stars', 'gpt-6-sol', '❌ Failed', '3 rows instead of 4'],
					['orders', 'gpt-6-sol', '✅ Passed', ''],
				],
			},
		},
		{
			case: 'a test the agent could not answer, with its error on one line',
			results: [
				result('stars', false, {
					message: 'error: Warehouse SQL request denied',
					errorMessage: 'Warehouse SQL request denied:\n  • api_key is required',
				}),
			],
			title: 'Scheduled tests: 1 of 1 failed',
			body: 'Failed: stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['stars', 'gpt-6-sol', '❌ Failed', 'Error: Warehouse SQL request denied: • api_key is required'],
				],
			},
		},
		{
			case: 'tests of different folders that share a name, and a model run at two efforts',
			results: [
				result('orders', false, { testPath: 'sales/orders.yml', message: 'values differ' }),
				result('orders', true, { testPath: 'support/orders.yml' }),
				result('stars', false, { reasoningEffort: 'low', message: 'actual is empty' }),
				result('stars', true, { reasoningEffort: 'high' }),
			],
			title: 'Scheduled tests: 2 of 3 failed',
			body: 'Failed: sales/orders.yml, stars',
			table: {
				headers: ['Test', 'Model', 'Result', 'Why'],
				rows: [
					['sales/orders.yml', 'gpt-6-sol', '❌ Failed', 'Other values than the reference SQL'],
					['stars', 'gpt-6-sol (low)', '❌ Failed', 'No data returned'],
					['support/orders.yml', 'gpt-6-sol', '✅ Passed', ''],
					['stars', 'gpt-6-sol (high)', '✅ Passed', ''],
				],
			},
		},
		{
			case: 'more failed tests than the body lists',
			results: ['a', 'b', 'c', 'd', 'e', 'f', 'g'].map((name) =>
				result(name, false, { message: 'actual is empty' }),
			),
			title: 'Scheduled tests: 7 of 7 failed',
			body: 'Failed: a, b, c, d, e and 2 more',
			table: expect.objectContaining({
				rows: expect.arrayContaining([['g', 'gpt-6-sol', '❌ Failed', 'No data returned']]),
			}),
		},
		{
			case: 'a run that broke, with its error',
			run: { ...RUN, status: 'failed' as const, errorMessage: 'The warehouse is unreachable' },
			results: [],
			title: 'Scheduled tests could not run',
			body: 'The warehouse is unreachable',
			table: undefined,
		},
	])(
		'tells who scheduled the tests about $case, with a link to the run',
		async ({ run, results, title, body, table }) => {
			await notifyScheduledTestsFailed(run ?? RUN, results);

			expect(mocks.getUser).toHaveBeenCalledWith({ id: 'user-1' });
			expect(mocks.deliver).toHaveBeenCalledTimes(1);
			expect(mocks.deliver.mock.calls[0][1]).toMatchObject({
				category: 'test_run',
				title,
				body,
				table,
				linkUrl: '/context-hub?testRun=run-1',
			});
		},
	);

	it.each([
		{ case: 'a run that passed', run: RUN },
		{ case: 'a cancelled run', run: { ...RUN, status: 'cancelled' as const } },
		{ case: 'a run whose owner was removed', run: { ...RUN, triggeredByUserId: null } },
	])('stays silent about $case', async ({ run }) => {
		const results = run === RUN ? PASSED_RESULTS : [result('revenue', false, { message: 'values differ' })];

		await notifyScheduledTestsFailed(run, results);

		expect(mocks.deliver).not.toHaveBeenCalled();
	});
});

describe('notifyRowSecurityBypassRequested', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.listUsersWithProjectAccess.mockResolvedValue([
			{ id: 'admin-1', role: 'admin' },
			{ id: 'admin-2', role: 'admin' },
			{ id: 'user-1', role: 'user' },
		]);
		mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
			ids.map((id) => ({ id, name: id, email: `${id}@example.com` })),
		);
		mocks.getStoryById.mockResolvedValue({ id: 'story-1', title: 'Revenue' });
		mocks.getStoryOwner.mockResolvedValue({ id: 'owner-1', name: 'Ada' });
		mocks.getStoryShareAccess.mockResolvedValue({
			visibility: 'specific',
			recipientUserIds: ['user-1'],
			allowedGroupIds: [],
		});
		mocks.listByProjectAndCategory.mockResolvedValue([]);
		mocks.getSharedStoryInfo.mockResolvedValue({ id: 'share-1', rowSecurityBypass: 'pending' });
		mocks.getUser.mockImplementation(async ({ id }: { id: string }) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		}));
		mocks.deliver.mockResolvedValue(undefined);
	});

	it.each([
		{
			requesterId: 'owner-1',
			requesterName: 'Ada',
			adminIds: ['admin-1', 'admin-2'],
			title: 'Ada asks to share Revenue with their row-level data rights',
		},
		{
			requesterId: 'admin-2',
			requesterName: 'Bob',
			adminIds: ['admin-1'],
			title: "Bob asks to share Revenue with Ada's row-level data rights",
		},
	])(
		'asks every other admin to review a request by $requesterName, and keeps a copy for them',
		async ({ requesterId, requesterName, adminIds, title }) => {
			mocks.getUserName.mockResolvedValue(requesterName);

			await notifyRowSecurityBypassRequested({ projectId: 'project-1', requesterId, storyIds: ['story-1'] });

			const recipientIds = mocks.deliver.mock.calls.map(([recipient]) => recipient.id);
			expect(recipientIds).toEqual([...adminIds, requesterId]);
			expect(mocks.deliver).toHaveBeenCalledWith(
				expect.anything(),
				expect.objectContaining({ title, linkUrl: expect.stringContaining('story-1') }),
				expect.anything(),
			);
			expect(mocks.deliver).toHaveBeenCalledWith(
				expect.objectContaining({ id: requesterId }),
				expect.objectContaining({ title: 'Waiting for an admin · Revenue' }),
				expect.anything(),
			);
			expect(mocks.deliverEmail.mock.calls.map(([recipient]) => recipient.id)).toEqual(adminIds);
		},
	);

	it('removes the Inbox copies instead of emailing a request decided while they were written', async () => {
		mocks.getUserName.mockResolvedValue('Ada');
		mocks.getSharedStoryInfo
			.mockResolvedValueOnce({ id: 'share-1', rowSecurityBypass: 'pending' })
			.mockResolvedValueOnce({ id: 'share-1', rowSecurityBypass: 'approved' });
		mocks.listByProjectAndCategory
			.mockResolvedValueOnce([])
			.mockResolvedValueOnce([
				review('pending-admin', 'admin-1', { role: 'approver', status: 'pending' }),
				review('approved-admin', 'admin-2', { role: 'approver', status: 'approved' }),
			]);

		await notifyRowSecurityBypassRequested({
			projectId: 'project-1',
			requesterId: 'owner-1',
			storyIds: ['story-1'],
		});

		expect(mocks.deletePendingNotifications).toHaveBeenCalledExactlyOnceWith(['pending-admin', 'approved-admin']);
		expect(mocks.deliverEmail).not.toHaveBeenCalled();
	});

	it("replaces the story's earlier items when the owner asks again", async () => {
		mocks.getUserName.mockResolvedValue('Ada');
		mocks.listByProjectAndCategory.mockResolvedValue([
			review('declined-admin', 'admin-1', { role: 'approver', status: 'declined' }),
			review('other-story', 'admin-1', { role: 'approver', status: 'pending', storyId: 'story-2' }),
		]);

		await notifyRowSecurityBypassRequested({
			projectId: 'project-1',
			requesterId: 'owner-1',
			storyIds: ['story-1'],
		});

		expect(mocks.deleteNotifications).toHaveBeenCalledWith(['declined-admin']);
		expect(mocks.updateNotification).not.toHaveBeenCalled();
		expect(mocks.deliver.mock.calls.map(([recipient]) => recipient.id)).toEqual(['admin-1', 'admin-2', 'owner-1']);
	});

	it.each([
		{ case: 'stays silent while its audience is the same', visibility: 'specific', recipientIds: [] },
		{
			case: 'asks again for its new audience, still from who first asked',
			visibility: 'project',
			recipientIds: ['admin-1', 'admin-2', 'owner-1'],
		},
	])('$case when an admin changes a waiting request', async ({ visibility, recipientIds }) => {
		mocks.getStoryShareAccess.mockResolvedValue({ visibility, recipientUserIds: ['user-1'], allowedGroupIds: [] });
		mocks.listByProjectAndCategory.mockResolvedValue([
			review('pending-owner', 'owner-1', { role: 'requester', status: 'pending' }),
		]);

		await notifyRowSecurityBypassRequested({
			projectId: 'project-1',
			requesterId: 'admin-2',
			storyIds: ['story-1'],
		});

		expect(mocks.deliver.mock.calls.map(([recipient]) => recipient.id)).toEqual(recipientIds);
		for (const [, notification] of mocks.deliver.mock.calls) {
			expect(notification.payload).toMatchObject({
				requesterId: 'owner-1',
				audienceLabel: 'Everyone in the project',
			});
		}
	});
});

describe('notifyRowSecurityBypassDecided', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
			ids.map((id) => ({ id, name: id, email: `${id}@example.com` })),
		);
		mocks.getUser.mockImplementation(async ({ id }: { id: string }) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		}));
		mocks.deliver.mockResolvedValue(undefined);
	});

	it("tells the owner about their rows and someone else who asked about the owner's rows", async () => {
		mocks.listByProjectAndCategory.mockResolvedValue([
			review('requester-item', 'member-1', { role: 'requester', status: 'pending', requesterName: 'Bob' }),
		]);

		await notifyRowSecurityBypassDecided({
			projectId: 'project-1',
			reviewerId: 'admin-1',
			reviewerName: 'Carl',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			isApproved: true,
			ownerId: 'owner-1',
		});

		const copies = Object.fromEntries(
			mocks.deliver.mock.calls.map(([recipient, item]) => [recipient.id, `${item.title} / ${item.body}`]),
		);
		expect(copies).toEqual({
			'owner-1':
				'Carl approved sharing a story with your row-level data rights / Viewers of "Revenue" now see your rows.',
			'member-1':
				'Carl approved sharing a story with Ada\'s row-level data rights / Viewers of "Revenue" now see Ada\'s rows.',
		});
	});

	it('names the owner when an admin approves without a prior request item', async () => {
		mocks.listByProjectAndCategory.mockResolvedValue([]);
		mocks.getUserName.mockResolvedValue('Ada');

		await notifyRowSecurityBypassDecided({
			projectId: 'project-1',
			reviewerId: 'admin-1',
			reviewerName: 'Carl',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			isApproved: true,
			ownerId: 'owner-1',
		});

		expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'owner-1' }),
			expect.objectContaining({
				title: 'Carl approved sharing a story with your row-level data rights',
				payload: expect.objectContaining({ requesterName: 'Ada', ownerName: 'Ada' }),
			}),
			expect.anything(),
		);
	});

	it("turns admins' items into the decision, and tells the owner again as a new unread item", async () => {
		mocks.listByProjectAndCategory.mockResolvedValue([
			review('reviewer-item', 'admin-1', { role: 'approver', status: 'pending' }),
			review('other-admin-item', 'admin-2', { role: 'approver', status: 'pending' }),
			review('owner-item', 'owner-1', { role: 'requester', status: 'pending' }),
		]);

		await notifyRowSecurityBypassDecided({
			projectId: 'project-1',
			reviewerId: 'admin-1',
			reviewerName: 'Bob',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			isApproved: false,
			ownerId: 'owner-1',
			note: 'Too broad',
		});

		expect(mocks.updateNotification.mock.calls.map(([id]) => id)).toEqual(['reviewer-item', 'other-admin-item']);
		expect(mocks.updateNotification).toHaveBeenCalledWith(
			'other-admin-item',
			expect.objectContaining({ title: 'Declined by Bob' }),
		);
		expect(mocks.deleteNotifications).toHaveBeenCalledWith(['owner-item']);
		expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'owner-1' }),
			expect.objectContaining({
				title: 'Bob declined sharing a story with your row-level data rights',
				body: 'Viewers of "Revenue" keep seeing their own rows. Bob: Too broad',
			}),
			expect.anything(),
		);
		expect(mocks.deliverEmail).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'owner-1' }),
			expect.anything(),
			expect.anything(),
		);
	});
});

describe('notifyOwnerOfSharingChange', () => {
	const change = { projectId: 'project-1', storyId: 'story-1', sharerId: 'admin-1' };

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStoryById.mockResolvedValue({ id: 'story-1', title: 'Revenue' });
		mocks.getStoryOwnerId.mockResolvedValue('owner-1');
		mocks.getUserName.mockResolvedValue('Carl');
		mocks.getUser.mockImplementation(async ({ id }: { id: string }) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		}));
		mocks.deliver.mockResolvedValue(undefined);
	});

	it.each([
		[
			'shares it with a group',
			{ kind: 'access', audience: '1 group' },
			'Carl changed the sharing of your story. It is now shared with 1 group.',
		],
		['stops sharing it', { kind: 'access', audience: null }, 'Carl stopped sharing your story with anyone.'],
		[
			'turns its public link on',
			{ kind: 'public_link_on' },
			'Carl turned on the public link of your story, so anyone with the link can open it.',
		],
	] as const)('tells the owner, in the Inbox and by email, when an admin %s', async (_label, sharingChange, body) => {
		await notifyOwnerOfSharingChange({ ...change, change: sharingChange });

		const item = expect.objectContaining({
			title: 'Revenue',
			body,
			linkUrl: '/stories/story-1',
			payload: {
				kind: 'story_sharing_change',
				storyId: 'story-1',
				storyTitle: 'Revenue',
				sharerName: 'Carl',
			},
		});
		expect(mocks.deliver).toHaveBeenCalledExactlyOnceWith(
			expect.objectContaining({ id: 'owner-1' }),
			item,
			expect.anything(),
		);
		expect(mocks.deliverEmail).toHaveBeenCalledOnce();
	});

	it('stays silent when the owner changes the sharing of their own story', async () => {
		await notifyOwnerOfSharingChange({
			...change,
			sharerId: 'owner-1',
			change: { kind: 'access', audience: null },
		});

		expect(mocks.deliver).not.toHaveBeenCalled();
		expect(mocks.deliverEmail).not.toHaveBeenCalled();
	});
});

describe('describeStoryAudience', () => {
	it.each([
		['groups when it names no one', [], ['group-1'], [], '1 group'],
		['external guests as people', [], [], [{ id: 'guest-1', email: 'client@example.com' }], '1 person'],
	])('counts %s', async (_label, recipientUserIds, allowedGroupIds, guests, label) => {
		mocks.getStoryShareAccess.mockResolvedValue({
			shareId: 'share-1',
			visibility: 'specific',
			recipientUserIds,
			allowedGroupIds,
		});
		mocks.listSharedStoryGuests.mockResolvedValue(guests);

		await expect(describeStoryAudience('project-1', 'story-1')).resolves.toBe(label);
	});
});

describe('withdrawRowSecurityReviews', () => {
	beforeEach(() => {
		vi.clearAllMocks();
	});

	it("removes the story's items that are still pending", async () => {
		mocks.listByProjectAndCategory.mockResolvedValue([
			review('pending-admin', 'admin-1', { role: 'approver', status: 'pending' }),
			review('pending-owner', 'owner-1', { role: 'requester', status: 'pending' }),
			review('approved-admin', 'admin-1', { role: 'approver', status: 'approved' }),
			review('other-story', 'admin-1', { role: 'approver', status: 'pending', storyId: 'story-2' }),
		]);

		await withdrawRowSecurityReviews('project-1', ['story-1']);

		expect(mocks.deletePendingNotifications).toHaveBeenCalledWith([
			'pending-admin',
			'pending-owner',
			'approved-admin',
		]);
	});
});

describe('story problems', () => {
	const EARLIEST_FAILURE = {
		failedAt: '2026-12-28T08:00:00.000Z',
		title: 'Refresh failed: Revenue',
		body: 'timeout',
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUser.mockResolvedValue({ id: 'owner-1', name: 'Ada', email: 'ada@example.com' });
		mocks.findStoryProblem.mockResolvedValue(null);
	});

	it('opens one item for a story that breaks, in the Inbox and by email', async () => {
		await failRefresh();

		expect(mocks.deliver).toHaveBeenCalledWith(
			expect.objectContaining({ id: 'owner-1' }),
			expect.objectContaining({ payload: expect.objectContaining({ status: 'failed', failures: 1 }) }),
			expect.anything(),
		);
		expect(mocks.deliverEmail).toHaveBeenCalledOnce();
		expect(mocks.updateNotification).not.toHaveBeenCalled();
	});

	it.each([
		{
			case: 'counts a failure in a row on the same item, keeping what it said before, without another email',
			previous: { failures: 2, earlierFailures: [EARLIEST_FAILURE] },
			failures: 3,
			earlierFailures: [
				{ failedAt: '2026-12-28T09:00:00.000Z', title: 'Refresh failed: Revenue', body: 'table missing' },
				EARLIEST_FAILURE,
			],
			emails: 0,
		},
		{
			case: 'reopens the same item by email for a story that breaks again, without its old failures',
			previous: { failures: 4, resolvedAt: '2026-12-27T10:00:00.000Z', earlierFailures: [EARLIEST_FAILURE] },
			failures: 1,
			earlierFailures: undefined,
			emails: 1,
		},
		{
			case: 'reopens by email an item from before failures were counted, as it may have worked since',
			previous: {},
			failures: 1,
			earlierFailures: undefined,
			emails: 1,
		},
	])('$case', async ({ previous, failures, earlierFailures, emails }) => {
		mocks.findStoryProblem.mockResolvedValue(problem(previous));

		await failRefresh();

		expect(mocks.updateNotification).toHaveBeenCalledWith('problem-1', {
			title: 'Scheduled refresh failed: Revenue',
			body: 'column renamed',
			payload: expect.objectContaining({ failures, resolvedAt: undefined, earlierFailures }),
			readAt: null,
			createdAt: expect.any(Date),
		});
		expect(mocks.deliver).not.toHaveBeenCalled();
		expect(mocks.deliverEmail).toHaveBeenCalledTimes(emails);
	});

	it('tells on the same item, unread and by email, that an automatic fix worked', async () => {
		mocks.findStoryProblem.mockResolvedValue(problem({ failures: 3, resolvedAt: '2026-12-27T10:00:00.000Z' }));

		await notifyStoryAutoFix({
			projectId: 'project-1',
			ownerId: 'owner-1',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			errorMessage: 'column renamed',
			trigger: 'schedule',
			outcome: 'fixed',
			summary: 'Renamed the column back.',
		});

		expect(mocks.updateNotification).toHaveBeenCalledWith(
			'problem-1',
			expect.objectContaining({
				title: 'nao fixed Revenue',
				payload: expect.objectContaining({ failures: 3, resolvedAt: expect.any(String) }),
				readAt: null,
			}),
		);
		expect(mocks.deliverEmail).toHaveBeenCalledOnce();
	});

	it('resolves every open item of a story that works again, keeping what they say', async () => {
		mocks.listOpenStoryProblems.mockResolvedValue([problem({ failures: 2 }), { ...problem({}), id: 'problem-2' }]);

		await resolveStoryProblem('story-1', 'refresh');

		expect(mocks.listOpenStoryProblems).toHaveBeenCalledWith('story-1', 'refresh');
		expect(mocks.updateNotification.mock.calls).toEqual([
			['problem-1', { payload: expect.objectContaining({ failures: 2, resolvedAt: expect.any(String) }) }],
			['problem-2', { payload: expect.objectContaining({ resolvedAt: expect.any(String) }) }],
		]);
	});

	function failRefresh() {
		return notifyStoryRefreshFailed({
			projectId: 'project-1',
			ownerId: 'owner-1',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			errorMessage: 'column renamed',
			trigger: 'schedule',
		});
	}

	function problem(progress: StoryProblemProgress) {
		return {
			id: 'problem-1',
			title: 'Refresh failed: Revenue',
			body: 'table missing',
			createdAt: new Date('2026-12-28T09:00:00.000Z'),
			payload: { kind: 'story_refresh', storyId: 'story-1', status: 'failed', ...progress },
		};
	}
});

describe('chat review notifications', () => {
	const CHAT_REVIEW = {
		id: 'review-1',
		chatId: 'chat-1',
		messageId: 'answer-1',
		requesterId: 'owner-1',
		requestNote: null,
		status: 'pending' as const,
		reviewerId: null,
		comment: null,
		createdAt: new Date(),
		reviewedAt: null,
	};

	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getUsersByIds.mockImplementation(async (ids: string[]) =>
			ids.map((id) => ({ id, name: id, email: `${id}@example.com` })),
		);
		mocks.getUser.mockImplementation(async ({ id }: { id: string }) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		}));
		mocks.deliver.mockResolvedValue(undefined);
	});

	it.each([
		{
			case: 'emails the data team while the request waits',
			currentStatus: 'pending',
			isPending: true,
			emailed: ['admin-1'],
			deleted: [],
		},
		{
			case: 'removes the Inbox copies instead of emailing a request decided while they were written',
			currentStatus: 'approved',
			isPending: false,
			emailed: [],
			deleted: ['pending-admin', 'approved-admin'],
		},
		{
			case: 'keeps the Inbox copies but emails nobody once an edit replaced the answer',
			currentStatus: null,
			isPending: true,
			emailed: [],
			deleted: [],
		},
	])('$case', async ({ currentStatus, isPending, emailed, deleted }) => {
		mocks.getChatReview.mockResolvedValue(currentStatus && { ...CHAT_REVIEW, status: currentStatus });
		mocks.isChatReviewPending.mockResolvedValue(isPending);
		mocks.listByProjectAndCategory.mockResolvedValue([
			chatReviewItem('pending-admin', 'admin-1', { role: 'approver', status: 'pending' }),
			chatReviewItem('approved-admin', 'admin-2', { role: 'approver', status: 'approved' }),
			chatReviewItem('other-review', 'admin-1', { role: 'approver', status: 'pending', reviewId: 'review-2' }),
		]);

		await notifyChatReviewRequested({
			projectId: 'project-1',
			review: CHAT_REVIEW,
			chatTitle: 'Revenue',
			requesterName: 'Ada',
			reviewerIds: ['admin-1'],
		});

		expect(mocks.deliver.mock.calls.map(([recipient, notice]) => [recipient.id, notice.isRead])).toEqual([
			['admin-1', undefined],
			['owner-1', true],
		]);
		expect(mocks.deliverEmail.mock.calls.map(([recipient]) => recipient.id)).toEqual(emailed);
		if (deleted.length) {
			expect(mocks.deletePendingNotifications).toHaveBeenCalledWith(deleted);
		} else {
			expect(mocks.deletePendingNotifications).not.toHaveBeenCalled();
		}
	});

	it.each([
		{ case: 'tells the requester as a new unread item', requesterRole: 'user', toldRequester: true },
		{ case: 'stays silent for a requester who left the project', requesterRole: null, toldRequester: false },
	])(
		"turns the current data team's items into the verdict, removes the others, and $case",
		async ({ requesterRole, toldRequester }) => {
			mocks.getUserRoleInProject.mockResolvedValue(requesterRole);
			mocks.listByProjectAndCategory.mockResolvedValue([
				chatReviewItem('reviewer-item', 'admin-1', { role: 'approver', status: 'pending' }),
				chatReviewItem('requester-item', 'owner-1', { role: 'requester', status: 'pending' }),
				chatReviewItem('former-reviewer-item', 'former-admin', { role: 'approver', status: 'pending' }),
			]);

			await notifyChatReviewDecided({
				projectId: 'project-1',
				review: { ...CHAT_REVIEW, status: 'needs_changes', reviewerId: 'admin-1', comment: 'Use net revenue' },
				chatTitle: 'Revenue',
				reviewerName: 'Bob',
				reviewerIds: ['admin-1'],
			});

			expect(mocks.updateNotification).toHaveBeenCalledExactlyOnceWith(
				'reviewer-item',
				expect.objectContaining({ title: 'Needs changes · Bob' }),
			);
			expect(mocks.deleteNotifications).toHaveBeenCalledWith(['requester-item', 'former-reviewer-item']);
			expect(mocks.deliver.mock.calls.map(([recipient]) => recipient.id)).toEqual(
				toldRequester ? ['owner-1'] : [],
			);
		},
	);

	it("removes the cancelled review's items that are still pending, the requester's included", async () => {
		mocks.listByProjectAndCategory.mockResolvedValue([
			chatReviewItem('pending-admin', 'admin-1', { role: 'approver', status: 'pending' }),
			chatReviewItem('pending-requester', 'owner-1', { role: 'requester', status: 'pending' }),
			chatReviewItem('approved-admin', 'admin-1', { role: 'approver', status: 'approved' }),
			chatReviewItem('other-review', 'admin-1', { role: 'approver', status: 'pending', reviewId: 'review-2' }),
		]);

		await withdrawChatReview('project-1', 'review-1');

		expect(mocks.deletePendingNotifications).toHaveBeenCalledExactlyOnceWith([
			'pending-admin',
			'pending-requester',
			'approved-admin',
		]);
	});
});

function chatReviewItem(
	id: string,
	userId: string,
	payload: { role: 'approver' | 'requester'; status: 'pending' | 'approved'; reviewId?: string },
) {
	return {
		id,
		userId,
		category: 'request',
		payload: {
			kind: 'chat_review',
			reviewId: 'review-1',
			chatId: 'chat-1',
			messageId: 'answer-1',
			chatTitle: 'Revenue',
			requesterId: 'owner-1',
			requesterName: 'Ada',
			requestNote: null,
			...payload,
		},
	};
}

function review(
	id: string,
	userId: string,
	payload: {
		role: 'approver' | 'requester';
		status: 'pending' | 'approved' | 'declined';
		storyId?: string;
		requesterName?: string;
	},
) {
	return {
		id,
		userId,
		category: 'request',
		payload: {
			kind: 'row_security_review',
			storyId: 'story-1',
			storyTitle: 'Revenue',
			requesterId: 'owner-1',
			requesterName: 'Ada',
			ownerName: 'Ada',
			audienceLabel: '1 person',
			...payload,
		},
	};
}
