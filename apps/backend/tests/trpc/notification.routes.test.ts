import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const mocks = vi.hoisted(() => ({
	listScopes: vi.fn(),
	addUnsubscribe: vi.fn(),
	removeUnsubscribe: vi.fn(),
	getUserRoleInProject: vi.fn(),
	emailEnabled: true,
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', orgId: 'org-id', name: 'Project', path: null })),
	getUserRoleInProject: mocks.getUserRoleInProject,
}));
vi.mock('../../src/queries/story.queries', () => ({}));
vi.mock('../../src/queries/story-delivery.queries', () => ({}));
vi.mock('../../src/queries/notification.queries', () => ({}));
vi.mock('../../src/queries/notification-unsubscribe.queries', () => ({
	listScopes: mocks.listScopes,
	addUnsubscribe: mocks.addUnsubscribe,
	removeUnsubscribe: mocks.removeUnsubscribe,
}));
vi.mock('../../src/services/email', () => ({
	emailService: { isEnabled: () => mocks.emailEnabled },
}));

import { notificationRoutes } from '../../src/trpc/notification.routes';
import { router } from '../../src/trpc/trpc';

const caller = createTestCaller(router(notificationRoutes));

describe('notification preferences', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.emailEnabled = true;
		mocks.getUserRoleInProject.mockResolvedValue('admin');
		mocks.listScopes.mockResolvedValue([]);
		mocks.addUnsubscribe.mockResolvedValue(undefined);
		mocks.removeUnsubscribe.mockResolvedValue(undefined);
	});

	it('keeps requests in the Inbox even when that category is muted', async () => {
		mocks.listScopes.mockResolvedValue(['in_app:category:request', 'email:category:shared']);

		const preferences = await caller.getPreferences();
		const requests = preferences.kinds.find((kind) => kind.id === 'requests');
		const shared = preferences.kinds.find((kind) => kind.id === 'shared');

		expect(requests?.inboxLocked).toBe(true);
		expect(requests?.channels.in_app).toBe(true);
		expect(shared?.channels.email).toBe(false);
	});

	it('refuses to turn off the Inbox for requests', async () => {
		await expect(
			caller.setChannel({ kindId: 'requests', channel: 'in_app', enabled: false }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(mocks.addUnsubscribe).not.toHaveBeenCalled();
	});

	it('turns off email for a kind by unsubscribing each of its categories', async () => {
		await caller.setChannel({ kindId: 'refreshes', channel: 'email', enabled: false });

		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'email:category:story_refresh');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'email:category:subscription');
	});

	it('turns off every Slack kind at once, and leaves locked Inbox kinds alone', async () => {
		await caller.setAllForChannel({ channel: 'slack', enabled: false });
		await caller.setAllForChannel({ channel: 'in_app', enabled: false });

		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'slack:category:request');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'slack:category:shared');
		expect(mocks.addUnsubscribe).not.toHaveBeenCalledWith('user-id', 'in_app:category:request');
		expect(mocks.addUnsubscribe).not.toHaveBeenCalledWith('user-id', 'in_app:category:story_health');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'in_app:category:shared');
	});

	it('lets a non-admin turn off their own budget, seat and scheduled test alerts', async () => {
		mocks.getUserRoleInProject.mockResolvedValue('user');

		const preferences = await caller.getPreferences();
		await caller.setChannel({ kindId: 'budgets', channel: 'in_app', enabled: false });

		expect(preferences.kinds.map((kind) => kind.id)).toContain('budgets');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'in_app:category:budget');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'in_app:category:seats');
		expect(mocks.addUnsubscribe).toHaveBeenCalledWith('user-id', 'in_app:category:test_run');
	});
});
