import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	isLicensed: true,
	role: 'admin' as 'admin' | 'user',
	wrappedEnabled: true,
	updateOrganizationWrappedEnabled: vi.fn(),
	getWrappedDeck: vi.fn(async (): Promise<{ year: number } | null> => ({ year: 2026 })),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/organization.queries', () => ({
	getUserOrgMembershipByProject: vi.fn(async () => ({
		organization: { id: 'org-id', wrappedEnabled: mocks.wrappedEnabled },
		role: mocks.role,
	})),
}));
vi.mock('../../src/services/license.service', () => ({
	hasEnterpriseLicense: vi.fn(async () => mocks.isLicensed),
}));
vi.mock('../../src/wrapped/wrapped.queries', () => ({
	countWrappedDecks: vi.fn(async () => ({ decks: 0, mine: 0 })),
	hasActivityPrompt: vi.fn(async () => true),
	updateOrganizationWrappedEnabled: mocks.updateOrganizationWrappedEnabled,
}));
vi.mock('../../src/wrapped/deck.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/wrapped/deck.service')>()),
	getWrappedDeck: mocks.getWrappedDeck,
}));

import { router } from '../../src/trpc/trpc';
import { wrappedRoutes } from '../../src/wrapped/wrapped.routes';
import { createTestCaller } from '../helpers/trpc-caller';

const caller = createTestCaller(router(wrappedRoutes));

describe('wrapped routes', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isLicensed = true;
		mocks.role = 'admin';
		mocks.wrappedEnabled = true;
	});

	it('lets admins of a licensed organization turn Wrapped off', async () => {
		await caller.setEnabled({ enabled: false });

		expect(mocks.updateOrganizationWrappedEnabled).toHaveBeenCalledWith('org-id', false);
	});

	it('closes the deck once a licensed organization turns Wrapped off', async () => {
		mocks.wrappedEnabled = false;

		await expect(caller.getAvailability()).resolves.toEqual({ enabled: false, canToggle: true, hasDeck: false });
		await expect(caller.getDeck({ timeZone: 'UTC' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.getWrappedDeck).not.toHaveBeenCalled();
	});

	it('keeps Wrapped on without a license, even when it was turned off before', async () => {
		mocks.isLicensed = false;
		mocks.wrappedEnabled = false;

		await expect(caller.getAvailability()).resolves.toEqual({ enabled: true, canToggle: false, hasDeck: true });
		await expect(caller.getDeck({ timeZone: 'UTC' })).resolves.toEqual({ year: 2026 });
		await expect(caller.setEnabled({ enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.updateOrganizationWrappedEnabled).not.toHaveBeenCalled();
	});

	it('answers not found to a member who has no Wrapped this year', async () => {
		mocks.getWrappedDeck.mockResolvedValueOnce(null);

		await expect(caller.getDeck({ timeZone: 'UTC' })).rejects.toMatchObject({ code: 'NOT_FOUND' });
	});

	it('forbids members who are not admins to manage it', async () => {
		mocks.role = 'user';

		await expect(caller.setEnabled({ enabled: false })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(caller.getMemberDeck({ userId: 'colleague' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		await expect(caller.regenerate({ timeZone: 'UTC' })).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(mocks.updateOrganizationWrappedEnabled).not.toHaveBeenCalled();
	});
});
