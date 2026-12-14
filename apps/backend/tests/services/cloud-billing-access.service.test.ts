import { afterEach, beforeEach, describe, expect, it, onTestFinished, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	getOrganizationWithBilling: vi.fn(),
	getProjectById: vi.fn(),
	listOrgSeatCandidates: vi.fn(async () => []),
	isCloudBillingEnabled: vi.fn(() => true),
	isOrganizationDeactivated: vi.fn(async () => false),
	isProjectDeactivated: vi.fn(async () => false),
}));

vi.mock('../../src/env', () => ({ isCloud: true, isCloudBillingEnabled: mocks.isCloudBillingEnabled }));
vi.mock('../../src/queries/organization-seat.queries', () => ({ listOrgSeatCandidates: mocks.listOrgSeatCandidates }));
vi.mock('../../src/queries/billing.queries', async () => ({
	getOrganizationWithBilling: mocks.getOrganizationWithBilling,
	getCloudBillingPolicy: async () => (await import('../helpers/cloud-billing-policy')).defaultCloudBillingPolicy,
}));
vi.mock('../../src/queries/organization.queries', () => ({
	isOrganizationDeactivated: mocks.isOrganizationDeactivated,
}));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectById: mocks.getProjectById,
	isProjectDeactivated: mocks.isProjectDeactivated,
}));

import {
	assertOrganizationCloudBillingAccess,
	assertProjectCloudBillingAccess,
	hasCloudBillingAccess,
	hasProjectCloudBillingAccess,
	invalidateOrganizationSeatCache,
	isActiveLocalTrial,
	isActiveTrialWithoutPaidPlan,
	isExpiredTrialWithoutPaidPlan,
} from '../../src/services/cloud-billing-access.service';
import type { BillingStatus } from '../../src/types/billing';

const now = new Date('2026-09-24T12:00:00.000Z');
const future = new Date('2026-09-25T12:00:00.000Z');
const past = new Date('2026-09-23T12:00:00.000Z');
const recentlyPast = new Date('2026-09-24T00:00:00.000Z');

describe('cloud billing access entitlement', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(now);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it.each([
		['unconfirmed local trial', entitlement('trialing', { trialEndsAt: future }), false],
		['confirmed local trial', entitlement('trialing', { trialEndsAt: future, billingAccessEndsAt: future }), true],
		[
			'trialing before its billing access end',
			entitlement('trialing', {
				stripeSubscriptionId: 'sub_trial',
				trialEndsAt: future,
				billingAccessEndsAt: future,
			}),
			true,
		],
		['expired trial', entitlement('trialing', { stripeSubscriptionId: 'sub_trial', trialEndsAt: past }), false],
		[
			'trial past its access end',
			entitlement('trialing', {
				stripeSubscriptionId: 'sub_trial',
				trialEndsAt: future,
				billingAccessEndsAt: past,
			}),
			false,
		],
		['trial missing its end', entitlement('trialing', { stripeSubscriptionId: 'sub_trial' }), false],
		[
			'paying trial within conversion grace',
			entitlement('trialing', {
				billingPlan: 'cloud_team_monthly_v1',
				stripeSubscriptionId: 'sub_trial',
				trialEndsAt: recentlyPast,
				billingAccessEndsAt: recentlyPast,
				hasDefaultPaymentMethod: true,
			}),
			true,
		],
		[
			'canceling paying trial past its end',
			entitlement('trialing', {
				stripeSubscriptionId: 'sub_trial',
				trialEndsAt: recentlyPast,
				billingAccessEndsAt: recentlyPast,
				hasDefaultPaymentMethod: true,
				cancellationScheduled: true,
			}),
			false,
		],
		[
			'active before its period end',
			entitlement('active', { billingPlan: 'cloud_monthly_v2', currentPeriodEndsAt: future }),
			true,
		],
		[
			'renewing active within reconciliation grace',
			entitlement('active', { billingPlan: 'cloud_monthly_v2', currentPeriodEndsAt: recentlyPast }),
			true,
		],
		[
			'renewing active past reconciliation grace',
			entitlement('active', { billingPlan: 'cloud_monthly_v2', currentPeriodEndsAt: past }),
			false,
		],
		['active missing its period end', entitlement('active', { billingPlan: 'cloud_monthly_v2' }), false],
		['active trial placeholder', entitlement('active', { currentPeriodEndsAt: future }), false],
		[
			'scheduled cancellation before access end',
			entitlement('active', {
				billingPlan: 'cloud_monthly_v2',
				cancellationScheduled: true,
				billingAccessEndsAt: future,
			}),
			true,
		],
		[
			'scheduled cancellation past access end',
			entitlement('active', {
				billingPlan: 'cloud_monthly_v2',
				cancellationScheduled: true,
				billingAccessEndsAt: past,
			}),
			false,
		],
		[
			'past due within its bounded payment grace',
			entitlement('past_due', {
				billingPlan: 'cloud_monthly_v2',
				currentPeriodStartsAt: past,
				currentPeriodEndsAt: recentlyPast,
			}),
			true,
		],
		[
			'past due beyond its bounded payment grace',
			entitlement('past_due', {
				billingPlan: 'cloud_monthly_v2',
				currentPeriodStartsAt: recentlyPast,
				currentPeriodEndsAt: past,
			}),
			false,
		],
		[
			'past due without a period end',
			entitlement('past_due', { billingPlan: 'cloud_monthly_v2', currentPeriodStartsAt: recentlyPast }),
			false,
		],
		['unpaid', entitlement('unpaid'), false],
		['paused', entitlement('paused'), false],
		['incomplete', entitlement('incomplete'), false],
		['incomplete expired', entitlement('incomplete_expired'), false],
		['canceled', entitlement('canceled'), false],
		['missing billing state', null, false],
	] as const)('%s', (_label, state, expected) => {
		expect(hasCloudBillingAccess(state)).toBe(expected);
	});

	it('does not activate an unconfirmed local trial', () => {
		const unconfirmedTrial = entitlement('trialing', { trialEndsAt: future });

		expect(hasCloudBillingAccess(unconfirmedTrial)).toBe(false);
		expect(isActiveLocalTrial(unconfirmedTrial, now.getTime())).toBe(false);
		expect(isActiveTrialWithoutPaidPlan(unconfirmedTrial, now.getTime())).toBe(false);
	});

	it.each([
		['expired local trial', entitlement('trialing', { trialEndsAt: past, billingAccessEndsAt: past }), true],
		[
			'trial with a paid plan',
			entitlement('trialing', {
				billingPlan: 'cloud_monthly_v2',
				stripeSubscriptionId: 'sub_trial',
				trialEndsAt: past,
				billingAccessEndsAt: past,
			}),
			false,
		],
	] as const)('%s expiration without a paid plan is %s', (_label, state, expected) => {
		expect(isExpiredTrialWithoutPaidPlan(state, now.getTime())).toBe(expected);
	});
});

describe('project cloud billing access', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		mocks.isCloudBillingEnabled.mockReturnValue(true);
	});

	it('grants access without looking up the project when cloud billing is disabled', async () => {
		mocks.isCloudBillingEnabled.mockReturnValue(false);

		await expect(hasProjectCloudBillingAccess('missing-project')).resolves.toBe(true);
		expect(mocks.getProjectById).not.toHaveBeenCalled();
	});

	it('denies access when the project does not exist', async () => {
		mocks.getProjectById.mockResolvedValue(null);

		await expect(hasProjectCloudBillingAccess('missing-project')).resolves.toBe(false);
	});

	it('denies access for a legacy cloud project without an organization', async () => {
		mocks.getProjectById.mockResolvedValue({ orgId: null });

		await expect(hasProjectCloudBillingAccess('orphaned-project')).resolves.toBe(false);
	});

	it('keeps free tier access for an assigned project without reading its billing', async () => {
		mocks.getProjectById.mockResolvedValue({ orgId: 'organization-1' });

		await expect(hasProjectCloudBillingAccess('project-1')).resolves.toBe(true);
		expect(mocks.getOrganizationWithBilling).not.toHaveBeenCalled();
	});

	it('denies access to a deactivated project even when cloud billing is disabled', async () => {
		mocks.isCloudBillingEnabled.mockReturnValue(false);
		mocks.isProjectDeactivated.mockResolvedValueOnce(true);

		await expect(hasProjectCloudBillingAccess('project-1')).resolves.toBe(false);
		await expect(assertProjectCloudBillingAccess('project-1')).resolves.toBeUndefined();
	});
});

describe('cloud billing access assertions', () => {
	beforeEach(() => {
		vi.clearAllMocks();
		invalidateOrganizationSeatCache('organization-1');
		mocks.isCloudBillingEnabled.mockReturnValue(true);
		mocks.getOrganizationWithBilling.mockResolvedValue({ bypassBilling: false, billing: entitlement('canceled') });
		mocks.listOrgSeatCandidates.mockResolvedValue(
			['user-1', 'user-2', 'user-3', 'user-4'].map((id, index) => ({
				id,
				name: id,
				email: `${id}@example.com`,
				orgRole: 'user',
				projectRoles: [],
				membershipClass: 'org_member',
				joinedAt: new Date(index),
				selectedAt: null,
				selectionExplicit: false,
			})),
		);
	});

	it('rejects a deactivated organization before looking at its billing', async () => {
		mocks.isOrganizationDeactivated.mockResolvedValueOnce(true);

		await expect(assertOrganizationCloudBillingAccess('organization-1')).rejects.toMatchObject({
			codeMessage: 'FORBIDDEN',
			message: 'This workspace has been deactivated. Contact nao support to restore it.',
		});
		expect(mocks.getOrganizationWithBilling).not.toHaveBeenCalled();
	});

	it.each([
		['the organization', () => assertOrganizationCloudBillingAccess('organization-1', 'user-4')],
		['a project', () => assertProjectCloudBillingAccess('project-1', 'user-4')],
	])(
		'keeps free tier seats for the first members of %s and leaves the rest read-only',
		async (_label, assertSeat) => {
			mocks.getProjectById.mockResolvedValue({ id: 'project-1', orgId: 'organization-1' });

			await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-3')).resolves.toBeUndefined();
			await expect(assertSeat()).rejects.toMatchObject({
				codeMessage: 'FORBIDDEN',
				name: 'CloudBillingSeatRestrictedError',
			});
		},
	);

	it('gives every member a seat when the organization bypasses billing', async () => {
		mocks.getOrganizationWithBilling.mockResolvedValue({ bypassBilling: true, billing: null });

		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-4')).resolves.toBeUndefined();
	});

	it('resolves the seats of an organization once for checks made close together', async () => {
		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-3')).resolves.toBeUndefined();
		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-4')).rejects.toThrow();

		expect(mocks.getOrganizationWithBilling).toHaveBeenCalledTimes(1);
		expect(mocks.listOrgSeatCandidates).toHaveBeenCalledTimes(1);
	});

	it.each([
		['the seats are invalidated', () => invalidateOrganizationSeatCache('organization-1')],
		['30 seconds have passed', () => vi.advanceTimersByTime(30_000)],
	])('resolves the seats again once %s', async (_label, expireSeats) => {
		vi.useFakeTimers();
		onTestFinished(() => {
			vi.useRealTimers();
		});
		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-4')).rejects.toThrow();
		mocks.getOrganizationWithBilling.mockResolvedValue({ bypassBilling: true, billing: null });
		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-4')).rejects.toThrow();

		expireSeats();

		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-4')).resolves.toBeUndefined();
	});

	it('does not keep a seat lookup that failed', async () => {
		mocks.getOrganizationWithBilling.mockRejectedValueOnce(new Error('database unavailable'));

		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-3')).rejects.toThrow(
			'database unavailable',
		);
		await expect(assertOrganizationCloudBillingAccess('organization-1', 'user-3')).resolves.toBeUndefined();
	});
});

function entitlement(
	billingStatus: BillingStatus,
	overrides: Partial<{
		billingPlan: string | null;
		stripeSubscriptionId: string;
		trialEndsAt: Date;
		currentPeriodStartsAt: Date;
		currentPeriodEndsAt: Date;
		billingAccessEndsAt: Date;
		cancellationScheduled: boolean;
		hasDefaultPaymentMethod: boolean;
	}> = {},
) {
	return {
		billingPlan: null,
		billingStatus,
		stripeSubscriptionId: null,
		trialEndsAt: null,
		currentPeriodStartsAt: null,
		currentPeriodEndsAt: null,
		billingAccessEndsAt: null,
		...overrides,
	};
}
