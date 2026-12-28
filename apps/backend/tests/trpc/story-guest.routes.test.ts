import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getStoryGuestView: vi.fn(),
	getPublicStoryView: vi.fn(),
	requirePublicStoryViewer: vi.fn(),
	requestStoryGuestCode: vi.fn(),
	verifyStoryGuestCode: vi.fn(),
	requireVerifiedStoryGuest: vi.fn(),
	getGuestCustomVersion: vi.fn(),
	getGuestCustomStoryQueryData: vi.fn(),
	getGuestCustomStoryNarratives: vi.fn(),
	getGuestCustomStoryChartPlugins: vi.fn(),
	getGuestCustomStoryImages: vi.fn(),
	getGuestCustomStoryMapBoundary: vi.fn(),
	getGuestCustomStoryState: vi.fn(),
	setCookie: vi.fn(),
}));

vi.mock('../../src/services/story-guest.service', () => ({
	getStoryGuestView: mocks.getStoryGuestView,
	getPublicStoryView: mocks.getPublicStoryView,
	requirePublicStoryViewer: mocks.requirePublicStoryViewer,
	requestStoryGuestCode: mocks.requestStoryGuestCode,
	verifyStoryGuestCode: mocks.verifyStoryGuestCode,
	requireVerifiedStoryGuest: mocks.requireVerifiedStoryGuest,
	getGuestCustomVersion: mocks.getGuestCustomVersion,
	getGuestCustomStoryQueryData: mocks.getGuestCustomStoryQueryData,
	getGuestCustomStoryNarratives: mocks.getGuestCustomStoryNarratives,
	getGuestCustomStoryChartPlugins: mocks.getGuestCustomStoryChartPlugins,
	getGuestCustomStoryImages: mocks.getGuestCustomStoryImages,
	getGuestCustomStoryMapBoundary: mocks.getGuestCustomStoryMapBoundary,
	getGuestCustomStoryState: mocks.getGuestCustomStoryState,
}));

import { storyGuestRoutes } from '../../src/trpc/story-guest.routes';
import type { Context } from '../../src/trpc/trpc';

const GUEST_ID = '11111111-1111-4111-8111-111111111111';
const PUBLIC_TOKEN = 'a'.repeat(43);

function caller(cookies: Record<string, string> = {}) {
	const ctx: Context = {
		session: null,
		mcpAppSession: null,
		selectedProjectId: null,
		selectedOrganizationId: null,
		requestSpan: undefined,
		clientIp: '127.0.0.1',
		cookies,
		setCookie: mocks.setCookie,
	};
	return storyGuestRoutes.createCaller(ctx);
}

describe('story guest routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.getStoryGuestView.mockResolvedValue({ verified: false });
		mocks.requestStoryGuestCode.mockResolvedValue(undefined);
		mocks.verifyStoryGuestCode.mockResolvedValue({ cookie: 'nao_story_guest=token' });
	});

	it('returns the guest view without requiring a nao session', async () => {
		await expect(caller().get({ guestId: GUEST_ID })).resolves.toEqual({ verified: false });
		expect(mocks.getStoryGuestView).toHaveBeenCalledWith(GUEST_ID, {});
	});

	it('always acknowledges a code request', async () => {
		await expect(caller().requestCode({ guestId: GUEST_ID })).resolves.toEqual({ ok: true });
	});

	it('stores the guest cookie after a correct code', async () => {
		await expect(caller().verifyCode({ guestId: GUEST_ID, code: '123456' })).resolves.toEqual({ ok: true });
		expect(mocks.setCookie).toHaveBeenCalledWith('nao_story_guest=token');
	});

	it('loads a custom story only after the guest cookie is checked', async () => {
		const guest = { id: GUEST_ID, storyId: 'story-1', projectId: 'project-1' };
		mocks.requireVerifiedStoryGuest.mockResolvedValue(guest);
		mocks.getGuestCustomVersion.mockResolvedValue({ title: 'App' });

		await expect(caller({ nao_story_guest: 'token' }).getCustomVersion({ guestId: GUEST_ID })).resolves.toEqual({
			title: 'App',
		});
		expect(mocks.requireVerifiedStoryGuest).toHaveBeenCalledWith(GUEST_ID, { nao_story_guest: 'token' });
		expect(mocks.getGuestCustomVersion).toHaveBeenCalledWith(guest);
	});

	it('opens the latest version of a custom story from a public link, whatever version it asks for', async () => {
		const viewer = { storyId: 'story-1', projectId: 'project-1' };
		const olderVersion = { publicToken: PUBLIC_TOKEN, versionNumber: 1 };
		mocks.requirePublicStoryViewer.mockResolvedValue(viewer);
		mocks.getGuestCustomVersion.mockResolvedValue({ title: 'App' });

		await expect(caller().getCustomVersion(olderVersion)).resolves.toEqual({ title: 'App' });
		await caller().getCustomStoryQueryData({ ...olderVersion, queryId: 'q_revenue' });

		expect(mocks.getGuestCustomVersion).toHaveBeenCalledWith(viewer);
		expect(mocks.getGuestCustomStoryQueryData).toHaveBeenCalledWith(viewer, 'q_revenue');
		expect(mocks.requireVerifiedStoryGuest).not.toHaveBeenCalled();
	});

	it('refuses a public link that is not a full token before reading anything', async () => {
		await expect(caller().get({ publicToken: 'short' })).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(mocks.getPublicStoryView).not.toHaveBeenCalled();
	});
});
