import { beforeEach, describe, expect, it, vi } from 'vitest';

import { createTestCaller } from '../helpers/trpc-caller';

const testState = vi.hoisted(() => ({
	billing: null as Record<string, unknown> | null,
	billingEnabled: true,
	membership: null as Record<string, unknown> | null,
}));
const stripeMocks = vi.hoisted(() => ({
	attachCustomer: vi.fn(),
	createCheckout: vi.fn(),
	createCustomer: vi.fn(),
	createPaymentMethod: vi.fn(),
	createPortal: vi.fn(),
	createResubscribe: vi.fn(),
	getSubscriptionPlan: vi.fn(),
	getSubscriptionCurrency: vi.fn(),
	getUpcomingInvoice: vi.fn(),
	listInvoices: vi.fn(),
	reconcileCustomer: vi.fn(),
	resumeSubscription: vi.fn(),
}));
const creditWalletMocks = vi.hoisted(() => ({
	getPurchaseByCheckoutSession: vi.fn(),
}));

vi.mock('../../src/auth', () => ({
	getSession: vi.fn(async () => null),
}));

vi.mock('../../src/queries/project.queries', () => ({}));

vi.mock('../../src/queries/organization.queries', () => ({
	getUserOrgMembershipByProject: vi.fn(async () => testState.membership),
	getUserOrgMembership: vi.fn(async () => testState.membership),
	getOrgMember: vi.fn(async () => testState.membership),
	getOrganizationById: vi.fn(async () => testState.membership?.organization ?? null),
}));

vi.mock('../../src/queries/user.queries', () => ({
	getUser: vi.fn(async () => ({ id: 'user-id', email: 'admin@example.com' })),
}));

vi.mock('../../src/queries/billing.queries', async () => ({
	attachStripeCustomer: stripeMocks.attachCustomer,
	getCloudBillingPolicy: vi.fn(
		async () => (await import('../helpers/cloud-billing-policy')).defaultCloudBillingPolicy,
	),
	getOrganizationBilling: vi.fn(async () => testState.billing),
	protectWorkspaceForSubscriptionCheckout: vi.fn(async () => true),
	getOrganizationWithBilling: vi.fn(async () =>
		testState.membership?.organization
			? { ...testState.membership.organization, billing: testState.billing }
			: null,
	),
}));

vi.mock('../../src/queries/organization-seat.queries', () => ({ listOrgSeatCandidates: vi.fn(async () => []) }));

vi.mock('../../src/queries/credit-wallet.queries', () => ({
	getCreditPurchaseByCheckoutSession: creditWalletMocks.getPurchaseByCheckoutSession,
}));

vi.mock('../../src/services/billing-reconciliation.service', () => ({
	reconcileCloudBillingCustomer: stripeMocks.reconcileCustomer,
}));

vi.mock('../../src/services/cloud-trial-provisioning.service', () => ({
	withCloudTrialPlaceholderCurrency: (_: unknown, operation: () => Promise<unknown>) => operation(),
}));

vi.mock('../../src/services/stripe.service', () => ({
	CloudSubscriptionUnavailableError: class extends Error {},
	CloudSubscriptionResumeError: class extends Error {},
	CloudInitialCheckoutUnavailableError: class extends Error {},
	createCloudCheckoutSession: stripeMocks.createCheckout,
	createCloudCustomer: stripeMocks.createCustomer,
	createCloudPaymentMethodSession: stripeMocks.createPaymentMethod,
	createCloudPortalSession: stripeMocks.createPortal,
	createCloudResubscribeSession: stripeMocks.createResubscribe,
	getCloudSubscriptionPlan: stripeMocks.getSubscriptionPlan,
	getCloudSubscriptionCurrency: stripeMocks.getSubscriptionCurrency,
	getCloudUpcomingInvoice: stripeMocks.getUpcomingInvoice,
	listCloudInvoices: stripeMocks.listInvoices,
	resumeCloudSubscription: stripeMocks.resumeSubscription,
}));

vi.mock('../../src/services/sso-group-mapping.service', () => ({
	isGroupRoleMappingActive: vi.fn(async () => false),
}));

vi.mock('../../src/utils/logger', () => ({
	logger: { error: vi.fn() },
}));

vi.mock('../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/env')>()),
	isCloudBillingEnabled: vi.fn(() => testState.billingEnabled),
}));

import * as orgQueries from '../../src/queries/organization.queries';
import * as stripeService from '../../src/services/stripe.service';
import { billingRoutes } from '../../src/trpc/billing.routes';
import { router } from '../../src/trpc/trpc';
import { HandlerError } from '../../src/utils/error';

const testRouter = router({ billing: billingRoutes });
const REQUEST_ID = 'c7cc1630-972f-4e2a-a412-9ef6c0e59ef9';

beforeEach(() => {
	testState.billing = null;
	testState.billingEnabled = true;
	testState.membership = null;
	vi.clearAllMocks();
});

describe('billing.getAccess', () => {
	it('returns minimal entitlement state to organization members', async () => {
		const trialEndsAt = new Date('2099-10-05T00:00:00.000Z');
		testState.membership = membership(
			{ billingStatus: 'trialing', stripeSubscriptionId: 'sub_trial', trialEndsAt },
			'member',
		);

		await expect(caller().billing.getAccess()).resolves.toEqual({
			organizationId: 'org-id',
			bypassBilling: false,
			canManageBilling: false,
			tier: 'trial',
			seatLimit: null,
			seatUserCount: 0,
			isReadOnly: false,
			hasAccess: true,
			status: 'trialing',
			trialEndsAt,
			accessEndsAt: trialEndsAt,
			trialAvailable: false,
			requiresBillingAction: false,
		});
	});

	it('returns the effective end of scheduled active access', async () => {
		const accessEndsAt = new Date('2099-11-05T00:00:00.000Z');
		testState.membership = membership({
			billingPlan: 'cloud_unlimited_monthly_v1',
			billingStatus: 'active',
			stripeSubscriptionId: 'sub_active',
			currentPeriodEndsAt: accessEndsAt,
			billingAccessEndsAt: accessEndsAt,
			cancellationScheduled: true,
		});

		await expect(caller().billing.getAccess()).resolves.toMatchObject({
			hasAccess: true,
			status: 'active',
			tier: 'unlimited',
			seatLimit: null,
			accessEndsAt,
		});
	});

	it('reports an expired trial as restricted', async () => {
		testState.membership = membership({
			billingStatus: 'trialing',
			stripeSubscriptionId: 'sub_trial',
			trialEndsAt: new Date('2020-10-05T00:00:00.000Z'),
		});

		await expect(caller().billing.getAccess()).resolves.toMatchObject({
			hasAccess: false,
			tier: 'free',
			canManageBilling: true,
		});
	});

	it('uses the active project organization before the stored organization selection', async () => {
		testState.membership = membership({ billingStatus: 'active' });

		await expect(caller('project-id', 'organization-id').billing.getAccess()).resolves.toMatchObject({
			status: 'active',
		});
		expect(orgQueries.getUserOrgMembershipByProject).toHaveBeenCalledWith('user-id', 'project-id');
		expect(orgQueries.getUserOrgMembership).not.toHaveBeenCalled();
	});
});

describe('billing.getStatus', () => {
	beforeEach(() => {
		stripeMocks.getSubscriptionCurrency.mockResolvedValue('usd');
		stripeMocks.getSubscriptionPlan.mockResolvedValue({
			key: 'cloud_team_monthly_v1',
			tier: 'team',
			interval: 'monthly',
			amount: 5_000,
			currency: 'usd',
		});
	});

	it('returns the organization billing projection and its live Stripe plan', async () => {
		const trialEndsAt = new Date('2099-10-05T00:00:00.000Z');
		testState.membership = membership({
			billingPlan: 'cloud_team_monthly_v1',
			billingStatus: 'trialing',
			billingAccessEndsAt: trialEndsAt,
			hasDefaultPaymentMethod: true,
			seatQuantity: 5,
			stripePriceId: 'price_team_monthly',
			stripeSubscriptionId: 'sub_team',
			trialEndsAt,
		});

		await expect(caller().billing.getStatus()).resolves.toMatchObject({
			plan: { key: 'cloud_team_monthly_v1', amount: 5_000, currency: 'usd', legacy: false },
			seatQuantity: 5,
			status: 'trialing',
			tier: 'trial',
			trialEndsAt,
			hasDefaultPaymentMethod: true,
			hasStripeSubscription: true,
			resubscribeAvailable: false,
			trialAvailable: false,
		});
		expect(stripeMocks.getSubscriptionPlan).toHaveBeenCalledWith('price_team_monthly', 'usd');
	});

	it('keeps paid plan selection open for a Stripe-backed placeholder trial', async () => {
		const trialEndsAt = new Date('2099-10-05T00:00:00.000Z');
		testState.membership = membership({
			billingStatus: 'trialing',
			billingAccessEndsAt: trialEndsAt,
			stripeCustomerId: 'cus_cloud',
			stripePriceId: 'price_cloud_trial',
			stripeSubscriptionId: 'sub_cloud_trial',
			trialEndsAt,
		});

		await expect(caller().billing.getStatus()).resolves.toMatchObject({
			hasStripeSubscription: true,
			needsPaidPlanSelection: true,
			paidPlanSelected: false,
			paymentMethodManagementAvailable: false,
			plan: null,
			resubscribeAvailable: false,
		});
		expect(stripeMocks.getSubscriptionPlan).not.toHaveBeenCalled();
	});

	it('allows resubscription while an expired placeholder is still projected as trialing', async () => {
		testState.membership = membership({
			billingStatus: 'trialing',
			billingPlan: null,
			billingAccessEndsAt: new Date('2020-10-05T00:00:00.000Z'),
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud_trial',
			trialEndsAt: new Date('2020-10-05T00:00:00.000Z'),
		});

		await expect(caller().billing.getStatus()).resolves.toMatchObject({
			needsPaidPlanSelection: false,
			paidPlanSelected: false,
			resubscribeAvailable: true,
			status: 'trialing',
			tier: 'free',
		});
	});

	it('marks a subscription on a pre-seat price as legacy', async () => {
		testState.membership = membership({
			billingPlan: 'cloud_monthly_v2',
			billingStatus: 'active',
			currentPeriodEndsAt: new Date('2099-10-05T00:00:00.000Z'),
			stripePriceId: 'price_legacy',
			stripeSubscriptionId: 'sub_cloud',
		});
		stripeMocks.getSubscriptionPlan.mockResolvedValue({
			key: 'cloud_monthly_v2',
			tier: 'unlimited',
			interval: 'monthly',
			amount: 200_000,
			currency: 'usd',
		});

		await expect(caller().billing.getStatus()).resolves.toMatchObject({
			plan: { amount: 200_000, legacy: true },
			tier: 'unlimited',
			seatLimit: null,
		});
	});

	it.each([
		['no paid subscription', {}, null],
		['a placeholder trial', { billingStatus: 'trialing', stripeSubscriptionId: 'sub_cloud_trial' }, null],
		['an active paid subscription', { billingPlan: 'cloud_team_monthly_v1', billingStatus: 'active' }, 'eur'],
		['a canceled paid subscription', { billingPlan: 'cloud_team_monthly_v1', billingStatus: 'canceled' }, null],
	] as const)('locks the currency only while a paid subscription is live (%s)', async (_, overrides, currency) => {
		stripeMocks.getSubscriptionCurrency.mockResolvedValue('eur');
		testState.membership = membership({ stripeSubscriptionId: 'sub_cloud', ...overrides });

		await expect(caller().billing.getStatus()).resolves.toMatchObject({ currency });
	});

	it('does not invent a plan for an uninitialized organization', async () => {
		testState.membership = membership({});

		await expect(caller().billing.getStatus()).resolves.toMatchObject({
			plan: null,
			pending: null,
			status: null,
			tier: 'free',
			trialAvailable: true,
		});
	});

	it('uses the selected project organization', async () => {
		testState.membership = membership({ billingStatus: 'active' });

		await expect(caller('project-id').billing.getStatus()).resolves.toMatchObject({ status: 'active' });
		expect(orgQueries.getUserOrgMembershipByProject).toHaveBeenCalledWith('user-id', 'project-id');
		expect(orgQueries.getUserOrgMembership).not.toHaveBeenCalled();
	});

	it('prefers the explicitly selected organization over the active project', async () => {
		testState.membership = membership({ billingStatus: 'active' });

		await expect(caller('project-id', 'organization-id').billing.getStatus()).resolves.toMatchObject({
			status: 'active',
		});
		expect(orgQueries.getUserOrgMembership).toHaveBeenCalledWith('user-id', 'organization-id');
		expect(orgQueries.getUserOrgMembershipByProject).not.toHaveBeenCalled();
	});

	it('hides Stripe configuration errors from the client', async () => {
		testState.membership = membership({
			billingPlan: 'cloud_team_monthly_v1',
			billingStatus: 'active',
			currentPeriodEndsAt: new Date('2099-10-05T00:00:00.000Z'),
			stripePriceId: 'price_team_monthly',
			stripeSubscriptionId: 'sub_team',
		});
		stripeMocks.getSubscriptionPlan.mockRejectedValueOnce(new Error('Invalid API Key provided: sk_live_****1234'));

		await expect(caller().billing.getStatus()).rejects.toMatchObject({
			code: 'INTERNAL_SERVER_ERROR',
			message: 'Unable to load billing status',
		});
	});

	it('rejects non-admin members', async () => {
		testState.membership = membership({}, 'member');

		await expect(caller().billing.getStatus()).rejects.toMatchObject({ code: 'FORBIDDEN' });
	});

	it('rejects an unknown selected project instead of choosing another organization', async () => {
		testState.membership = membership({ billingStatus: 'active' });
		vi.mocked(orgQueries.getUserOrgMembershipByProject).mockResolvedValueOnce(null);

		await expect(caller('stale-project-id').billing.getStatus()).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(orgQueries.getUserOrgMembership).not.toHaveBeenCalled();
	});

	it('rejects an unknown selected organization instead of choosing another organization', async () => {
		testState.membership = membership({ billingStatus: 'active' });
		vi.mocked(orgQueries.getUserOrgMembership).mockResolvedValueOnce(null);

		await expect(caller(null, 'stale-organization-id').billing.getStatus()).rejects.toMatchObject({
			code: 'NOT_FOUND',
		});
		expect(stripeMocks.getSubscriptionPlan).not.toHaveBeenCalled();
	});

	it('returns not found before authentication when cloud billing is disabled', async () => {
		testState.billingEnabled = false;

		await expect(anonymousCaller().billing.getStatus()).rejects.toMatchObject({ code: 'NOT_FOUND' });
		expect(orgQueries.getUserOrgMembership).not.toHaveBeenCalled();
	});
});

describe('billing.createTrialCheckoutSession', () => {
	beforeEach(() => {
		testState.membership = membership({});
		stripeMocks.createCustomer.mockResolvedValue({ id: 'cus_cloud' });
		stripeMocks.attachCustomer.mockResolvedValue({
			orgId: 'org-id',
			stripeCustomerId: 'cus_cloud',
		});
		stripeMocks.createCheckout.mockResolvedValue('https://checkout.stripe.com/trial');
	});

	it('allows an admin to subscribe before the trial starts', async () => {
		await expect(
			caller().billing.createTrialCheckoutSession({
				planKey: 'cloud_team_monthly_v1',
				seats: 4,
				currency: 'eur',
			}),
		).resolves.toEqual({ url: 'https://checkout.stripe.com/trial' });
		expect(stripeMocks.createCheckout).toHaveBeenCalledWith({
			planKey: 'cloud_team_monthly_v1',
			quantity: 4,
			currency: 'eur',
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
		});
	});

	it('uses the remaining local trial when an admin chooses a plan', async () => {
		const trialEndsAt = new Date('2099-10-08T00:00:00.000Z');
		testState.membership = membership({
			billingStatus: 'trialing',
			billingAccessEndsAt: trialEndsAt,
			trialStartedAt: new Date('2099-09-24T00:00:00.000Z'),
			trialEndsAt,
		});

		await expect(
			caller().billing.createTrialCheckoutSession({ planKey: 'cloud_unlimited_yearly_v1', currency: 'usd' }),
		).resolves.toEqual({ url: 'https://checkout.stripe.com/trial' });
		expect(stripeMocks.createCheckout).toHaveBeenCalledWith({
			planKey: 'cloud_unlimited_yearly_v1',
			quantity: 1,
			currency: 'usd',
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
			trialEnd: trialEndsAt,
		});
	});

	it('uses the remaining Stripe-backed placeholder trial when an admin chooses a plan', async () => {
		const trialEndsAt = new Date('2099-10-08T00:00:00.000Z');
		testState.membership = membership({
			billingStatus: 'trialing',
			billingAccessEndsAt: trialEndsAt,
			stripeCustomerId: 'cus_cloud',
			stripePriceId: 'price_cloud_trial',
			stripeSubscriptionId: 'sub_cloud_trial',
			trialEndsAt,
		});

		await expect(
			caller().billing.createTrialCheckoutSession({
				planKey: 'cloud_team_monthly_v1',
				seats: 4,
				currency: 'eur',
			}),
		).resolves.toEqual({ url: 'https://checkout.stripe.com/trial' });
		expect(stripeMocks.createCheckout).toHaveBeenCalledWith({
			planKey: 'cloud_team_monthly_v1',
			quantity: 4,
			currency: 'eur',
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
			trialEnd: trialEndsAt,
		});
		expect(stripeMocks.createCustomer).not.toHaveBeenCalled();
	});

	it.each([
		['an unknown plan', { planKey: 'cloud_monthly_v2' }],
		['Team without a valid seat count', { planKey: 'cloud_team_monthly_v1', seats: 2 }],
	])('rejects %s before creating Stripe objects', async (_label, input) => {
		await expect(caller().billing.createTrialCheckoutSession(input as never)).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(stripeMocks.createCustomer).not.toHaveBeenCalled();
		expect(stripeMocks.createCheckout).not.toHaveBeenCalled();
	});

	it('rejects non-admin members before creating Stripe trial objects', async () => {
		testState.membership = membership({}, 'member');

		await expect(
			caller().billing.createTrialCheckoutSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).rejects.toMatchObject({
			code: 'FORBIDDEN',
		});
		expect(stripeMocks.createCustomer).not.toHaveBeenCalled();
		expect(stripeMocks.createCheckout).not.toHaveBeenCalled();
	});

	it('does not offer a second trial after one has started', async () => {
		testState.membership = membership({
			billingStatus: 'trialing',
			trialStartedAt: new Date('2026-09-24T00:00:00.000Z'),
			trialEndsAt: new Date('2026-10-08T00:00:00.000Z'),
		});

		await expect(
			caller().billing.createTrialCheckoutSession({ planKey: 'cloud_unlimited_yearly_v1' }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(stripeMocks.createCustomer).not.toHaveBeenCalled();
		expect(stripeMocks.createCheckout).not.toHaveBeenCalled();
	});

	it('maps unavailable Stripe trial Checkout to a conflict', async () => {
		const trialEndsAt = new Date('2099-10-08T00:00:00.000Z');
		testState.membership = membership({
			billingStatus: 'trialing',
			billingAccessEndsAt: trialEndsAt,
			trialStartedAt: new Date('2099-09-24T00:00:00.000Z'),
			trialEndsAt,
		});
		stripeMocks.createCheckout.mockRejectedValueOnce(
			new stripeService.CloudInitialCheckoutUnavailableError('Trial Checkout is unavailable'),
		);

		await expect(
			caller().billing.createTrialCheckoutSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).rejects.toMatchObject({
			code: 'CONFLICT',
			message: 'Trial Checkout is unavailable',
		});
	});
});

describe('billing.confirmCreditTopUp', () => {
	beforeEach(() => {
		testState.billingEnabled = true;
		testState.membership = membership({});
		vi.clearAllMocks();
	});

	it('hides purchase lookup errors from the client', async () => {
		creditWalletMocks.getPurchaseByCheckoutSession.mockRejectedValueOnce(
			new Error('relation "credit_purchase" does not exist'),
		);

		await expect(caller().billing.confirmCreditTopUp({ checkoutSessionId: 'cs_credit' })).rejects.toMatchObject({
			code: 'INTERNAL_SERVER_ERROR',
			message: 'Unable to confirm credit Checkout',
		});
	});
});

describe('billing management mutations', () => {
	beforeEach(() => {
		testState.membership = membership({
			billingPlan: 'cloud_unlimited_monthly_v1',
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud',
		});
		stripeMocks.createPaymentMethod.mockResolvedValue('https://billing.stripe.com/payment-method');
		stripeMocks.createPortal.mockResolvedValue('https://billing.stripe.com/session');
		stripeMocks.createResubscribe.mockResolvedValue('https://checkout.stripe.com/subscription');
		stripeMocks.resumeSubscription.mockResolvedValue({});
	});

	it('returns Stripe invoice history', async () => {
		const invoices = [{ id: 'in_cloud', total: 200_000 }];
		stripeMocks.listInvoices.mockResolvedValue(invoices);

		await expect(caller().billing.getInvoices()).resolves.toEqual(invoices);
		expect(stripeService.listCloudInvoices).toHaveBeenCalledWith('cus_cloud');
	});

	it('preserves conflict errors from billing handlers', async () => {
		stripeMocks.listInvoices.mockRejectedValueOnce(new HandlerError('CONFLICT', 'Billing update in progress'));

		await expect(caller().billing.getInvoices()).rejects.toMatchObject({
			code: 'CONFLICT',
			message: 'Billing update in progress',
		});
	});

	it('rejects invoice history access for non-admin members', async () => {
		testState.membership = membership({ stripeCustomerId: 'cus_cloud' }, 'member');

		await expect(caller().billing.getInvoices()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(stripeService.listCloudInvoices).not.toHaveBeenCalled();
	});

	it('returns the next payment exactly as previewed by Stripe', async () => {
		const preview = {
			amountDue: 100_000,
			currency: 'usd',
			nextPaymentAt: new Date('2026-10-08T00:00:00.000Z'),
			promotionCodes: ['EARLY50'],
		};
		stripeMocks.getUpcomingInvoice.mockResolvedValue(preview);

		await expect(caller().billing.getUpcomingInvoice()).resolves.toEqual(preview);
		expect(stripeService.getCloudUpcomingInvoice).toHaveBeenCalledWith('sub_cloud');
	});

	it('rejects next payment previews for non-admin members', async () => {
		testState.membership = membership({ stripeSubscriptionId: 'sub_cloud' }, 'member');

		await expect(caller().billing.getUpcomingInvoice()).rejects.toMatchObject({ code: 'FORBIDDEN' });
		expect(stripeService.getCloudUpcomingInvoice).not.toHaveBeenCalled();
	});

	it('returns no upcoming invoice preview without a subscription', async () => {
		testState.membership = membership({ stripeCustomerId: 'cus_cloud' });

		await expect(caller().billing.getUpcomingInvoice()).resolves.toBeNull();
		expect(stripeService.getCloudUpcomingInvoice).not.toHaveBeenCalled();
	});

	it('syncs the persisted projection from current Stripe state', async () => {
		await expect(caller().billing.syncStripeBilling()).resolves.toEqual({ synced: true });
		expect(stripeMocks.reconcileCustomer).toHaveBeenCalledWith({
			stripeCustomerId: 'cus_cloud',
			organizationIdHint: 'org-id',
		});
	});

	it('reports that no Stripe sync occurred without a Customer', async () => {
		testState.membership = membership({});

		await expect(caller().billing.syncStripeBilling()).resolves.toEqual({ synced: false });
		expect(stripeMocks.reconcileCustomer).not.toHaveBeenCalled();
	});

	it('opens the Stripe Customer Portal', async () => {
		await expect(caller().billing.createPortalSession({ requestId: REQUEST_ID })).resolves.toEqual({
			url: 'https://billing.stripe.com/session',
		});
		expect(stripeService.createCloudPortalSession).toHaveBeenCalledWith({
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
			requestId: REQUEST_ID,
		});
	});

	it('opens Stripe payment-method management', async () => {
		await expect(caller().billing.createPaymentMethodSession({ requestId: REQUEST_ID })).resolves.toEqual({
			url: 'https://billing.stripe.com/payment-method',
		});
		expect(stripeService.createCloudPaymentMethodSession).toHaveBeenCalledWith({
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
			requestId: REQUEST_ID,
		});
	});

	it('rejects payment-method management without a paid plan', async () => {
		testState.membership = membership({
			billingStatus: 'trialing',
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud_trial',
		});

		await expect(
			caller().billing.createPaymentMethodSession({ requestId: 'c7cc1630-972f-4e2a-a412-9ef6c0e59ef9' }),
		).rejects.toMatchObject({ code: 'BAD_REQUEST' });
		expect(stripeService.createCloudPaymentMethodSession).not.toHaveBeenCalled();
	});

	it('starts a paid subscription Checkout only after a terminal subscription', async () => {
		testState.membership = membership({
			billingStatus: 'canceled',
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud',
		});

		await expect(
			caller().billing.createResubscribeSession({ planKey: 'cloud_unlimited_yearly_v1' }),
		).resolves.toEqual({
			url: 'https://checkout.stripe.com/subscription',
		});
		expect(stripeService.createCloudResubscribeSession).toHaveBeenCalledWith({
			planKey: 'cloud_unlimited_yearly_v1',
			quantity: 1,
			currency: 'usd',
			organizationId: 'org-id',
			stripeCustomerId: 'cus_cloud',
			allowMissingHistory: false,
		});
	});

	it('rejects subscription history without its Stripe Customer', async () => {
		testState.membership = membership({
			billingStatus: 'canceled',
			stripeSubscriptionId: 'sub_cloud',
		});

		await expect(
			caller().billing.createResubscribeSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(stripeMocks.createCustomer).not.toHaveBeenCalled();
		expect(stripeMocks.createResubscribe).not.toHaveBeenCalled();
	});

	it('starts a paid recovery Checkout when the trial was recorded without a subscription', async () => {
		testState.membership = membership({
			billingStatus: 'trialing',
			trialStartedAt: new Date('2026-09-24T00:00:00.000Z'),
			trialEndsAt: new Date('2026-10-08T00:00:00.000Z'),
		});
		stripeMocks.createCustomer.mockResolvedValue({ id: 'cus_recovery' });
		stripeMocks.attachCustomer.mockResolvedValue({
			orgId: 'org-id',
			stripeCustomerId: 'cus_recovery',
		});

		await expect(
			caller().billing.createResubscribeSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).resolves.toEqual({
			url: 'https://checkout.stripe.com/subscription',
		});
		expect(stripeService.createCloudResubscribeSession).toHaveBeenCalledWith({
			planKey: 'cloud_unlimited_monthly_v1',
			quantity: 1,
			currency: 'usd',
			organizationId: 'org-id',
			stripeCustomerId: 'cus_recovery',
			allowMissingHistory: true,
		});
	});

	it('rejects a second Checkout while the subscription is current', async () => {
		testState.membership = membership({
			billingStatus: 'active',
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud',
		});

		await expect(
			caller().billing.createResubscribeSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).rejects.toMatchObject({
			code: 'BAD_REQUEST',
		});
		expect(stripeService.createCloudResubscribeSession).not.toHaveBeenCalled();
	});

	it('maps unavailable Stripe subscription Checkout to a conflict', async () => {
		testState.membership = membership({
			billingStatus: 'canceled',
			stripeCustomerId: 'cus_cloud',
			stripeSubscriptionId: 'sub_cloud',
		});
		stripeMocks.createResubscribe.mockRejectedValueOnce(
			new stripeService.CloudSubscriptionUnavailableError('Subscription Checkout is unavailable'),
		);

		await expect(
			caller().billing.createResubscribeSession({ planKey: 'cloud_unlimited_monthly_v1' }),
		).rejects.toMatchObject({
			code: 'CONFLICT',
			message: 'Subscription Checkout is unavailable',
		});
	});

	it('requests an idempotent paused-subscription resume', async () => {
		await expect(caller().billing.resumeSubscription({ requestId: REQUEST_ID })).resolves.toEqual({
			pending: true,
		});
		expect(stripeService.resumeCloudSubscription).toHaveBeenCalledWith({
			organizationId: 'org-id',
			stripeSubscriptionId: 'sub_cloud',
			requestId: REQUEST_ID,
		});
	});

	it('maps an unavailable Stripe subscription resume to a bad request', async () => {
		stripeMocks.resumeSubscription.mockRejectedValueOnce(
			new stripeService.CloudSubscriptionResumeError('Subscription cannot be resumed'),
		);

		await expect(caller().billing.resumeSubscription({ requestId: REQUEST_ID })).rejects.toMatchObject({
			code: 'BAD_REQUEST',
			message: 'Subscription cannot be resumed',
		});
	});
});

function caller(selectedProjectId: string | null = null, selectedOrganizationId: string | null = null) {
	return createTestCaller(testRouter, { selectedProjectId, selectedOrganizationId });
}

function anonymousCaller() {
	return testRouter.createCaller({ session: null, selectedProjectId: null } as never);
}

function membership(organization: Record<string, unknown>, role = 'admin') {
	testState.billing =
		Object.keys(organization).length === 0
			? null
			: {
					orgId: 'org-id',
					billingPlan: null,
					billingStatus: null,
					trialStartedAt: null,
					trialEndsAt: null,
					stripeCustomerId: null,
					stripeSubscriptionId: null,
					stripePriceId: null,
					currentPeriodEndsAt: null,
					cancellationScheduled: null,
					seatQuantity: null,
					hasDefaultPaymentMethod: null,
					billingAccessEndsAt: null,
					billingUpdatedAt: null,
					billingSyncToken: null,
					...organization,
				};
	return {
		orgId: 'org-id',
		userId: 'user-id',
		role,
		createdAt: new Date(),
		organization: {
			id: 'org-id',
			name: 'Test Organization',
			bypassBilling: false,
		},
	};
}
