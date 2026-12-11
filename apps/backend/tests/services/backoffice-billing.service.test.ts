import '../../src/env';

import { describe, expect, it, vi } from 'vitest';

import type { DBOrganizationBilling } from '../../src/db/abstractSchema';
import { type BillingSummaryContext, toBillingSummary } from '../../src/services/backoffice-billing.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'billing-summary-org';
const FREE_SEAT_LIMIT = 3;
const inTenDays = () => new Date(Date.now() + 10 * 24 * 60 * 60 * 1_000);

describe('toBillingSummary', () => {
	it.each([
		{
			case: 'bypassed billing gives everyone a seat',
			bypassBilling: true,
			billing: null,
			seats: { seatUserCount: 5, deselectedUserCount: 1 },
			expected: { tier: 'bypass', seatLimit: null, readOnlyUserCount: 0 },
		},
		{
			case: 'free tier seats people up to the free limit',
			billing: null,
			seats: { seatUserCount: 5, deselectedUserCount: 0 },
			expected: { tier: 'free', seatLimit: FREE_SEAT_LIMIT, readOnlyUserCount: 2 },
		},
		{
			case: 'deselected people stay read-only under the limit',
			billing: null,
			seats: { seatUserCount: 3, deselectedUserCount: 1 },
			expected: { tier: 'free', seatLimit: FREE_SEAT_LIMIT, readOnlyUserCount: 1 },
		},
		{
			case: 'team tier seats people up to the seats bought',
			billing: billing({
				billingPlan: 'cloud_team_monthly_v1',
				billingStatus: 'active',
				seatQuantity: 4,
				currentPeriodEndsAt: inTenDays(),
			}),
			seats: { seatUserCount: 6, deselectedUserCount: 0 },
			expected: { tier: 'team', planTier: 'team', legacyPlan: false, seatLimit: 4, readOnlyUserCount: 2 },
		},
		{
			case: 'a trial gives everyone a seat',
			billing: billing({ billingStatus: 'trialing', trialEndsAt: inTenDays(), billingAccessEndsAt: inTenDays() }),
			seats: { seatUserCount: 8, deselectedUserCount: 2 },
			expected: { tier: 'trial', seatLimit: null, readOnlyUserCount: 0 },
		},
		{
			case: 'a legacy plan is unlimited',
			billing: billing({
				billingPlan: 'cloud_monthly_v2',
				billingStatus: 'active',
				currentPeriodEndsAt: inTenDays(),
			}),
			seats: { seatUserCount: 12, deselectedUserCount: 0 },
			expected: { tier: 'unlimited', planTier: 'unlimited', legacyPlan: true, readOnlyUserCount: 0 },
		},
	])('$case', ({ bypassBilling = false, billing, seats, expected }) => {
		const context: BillingSummaryContext = {
			freeSeatLimit: FREE_SEAT_LIMIT,
			seatUsage: new Map([[ORG_ID, seats]]),
		};

		const summary = toBillingSummary({ id: ORG_ID, bypassBilling, billing }, context);

		expect(summary).toMatchObject({ seatUserCount: seats.seatUserCount, ...expected });
	});

	it('reports every organization as bypassed while cloud billing is disabled', () => {
		const summary = toBillingSummary(
			{ id: ORG_ID, bypassBilling: false, billing: null },
			{ freeSeatLimit: null, seatUsage: new Map([[ORG_ID, { seatUserCount: 9, deselectedUserCount: 0 }]]) },
		);

		expect(summary).toMatchObject({ tier: 'bypass', seatLimit: null, seatUserCount: 9, readOnlyUserCount: 0 });
	});
});

function billing(values: Partial<DBOrganizationBilling>): DBOrganizationBilling {
	return {
		orgId: ORG_ID,
		billingPlan: null,
		billingStatus: null,
		trialStartedAt: null,
		trialEndsAt: null,
		stripeCustomerId: null,
		stripeSubscriptionId: null,
		stripePriceId: null,
		seatQuantity: null,
		stripeSubscriptionScheduleId: null,
		pendingBillingPlan: null,
		pendingSeatQuantity: null,
		pendingFreeSeatUserIds: null,
		currentPeriodStartsAt: null,
		currentPeriodEndsAt: null,
		cancellationScheduled: null,
		hasDefaultPaymentMethod: null,
		billingAccessEndsAt: null,
		billingUpdatedAt: null,
		billingSyncToken: null,
		...values,
	};
}
