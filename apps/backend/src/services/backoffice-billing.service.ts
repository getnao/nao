/* @license Enterprise */

import type { DBOrganizationBilling } from '../db/abstractSchema';
import { isCloudBillingEnabled } from '../env';
import * as backofficeBillingQueries from '../queries/backoffice-billing.queries';
import * as billingQueries from '../queries/billing.queries';
import { countSeatUsageByOrganization, type OrganizationSeatUsage } from '../queries/organization-seat.queries';
import { type BillingStatus, type CloudBillingTier, findCloudBillingPlan } from '../types/billing';
import { HandlerError } from '../utils/error';
import { logger } from '../utils/logger';
import { getCreditsOverview } from './backoffice-credits.service';
import {
	getCloudBillingAccessEndsAt,
	hasCloudBillingAccess,
	resolveCloudEntitlement,
} from './cloud-billing-access.service';
import type { CloudSubscriptionRevenue, StripeAccountInvoice } from './stripe.service';
import * as stripeService from './stripe.service';

const DAY_MS = 24 * 60 * 60 * 1_000;
const REVENUE_MONTHS = 12;
const RECENT_INVOICE_LIMIT = 30;
const RECENT_EVENT_LIMIT = 50;

type MoneyByCurrency = Record<string, number>;
type OrganizationWithBillingRow = Awaited<
	ReturnType<typeof backofficeBillingQueries.listOrganizationsWithBilling>
>[number];

export type BackofficeBillingState =
	| 'paying'
	| 'trialing'
	| 'past_due'
	| 'paused'
	| 'unpaid'
	| 'incomplete'
	| 'churned'
	| 'bypassed'
	| 'none';

/** `freeSeatLimit` is null while cloud billing is disabled, because every organization is then bypassed. */
export type BillingSummaryContext = {
	freeSeatLimit: number | null;
	seatUsage: Map<string, OrganizationSeatUsage>;
};

type BillingSummaryOrganization = { id: string; bypassBilling: boolean; billing: DBOrganizationBilling | null };

export async function loadBillingSummaryContext(orgIds?: string[]): Promise<BillingSummaryContext> {
	const [policy, seatUsage] = await Promise.all([
		isCloudBillingEnabled() ? billingQueries.getCloudBillingPolicy() : null,
		countSeatUsageByOrganization(orgIds),
	]);
	return { freeSeatLimit: policy?.freeSeatLimit ?? null, seatUsage };
}

export function toBillingSummary(
	{ id, bypassBilling, billing }: BillingSummaryOrganization,
	context: BillingSummaryContext,
) {
	const plan = findCloudBillingPlan(billing?.billingPlan);
	const entitlement = resolveEntitlement(bypassBilling, billing, context.freeSeatLimit);
	const seatUsage = context.seatUsage.get(id) ?? { seatUserCount: 0, deselectedUserCount: 0 };
	return {
		state: billingState(bypassBilling, billing?.billingStatus ?? null),
		tier: entitlement.tier,
		status: billing?.billingStatus ?? null,
		plan: billing?.billingPlan ?? null,
		planTier: plan?.tier ?? null,
		legacyPlan: plan?.legacy ?? false,
		interval: plan?.interval ?? null,
		seatQuantity: billing?.seatQuantity ?? null,
		seatLimit: entitlement.seatLimit,
		seatUserCount: seatUsage.seatUserCount,
		readOnlyUserCount: countReadOnlyUsers(seatUsage, entitlement.seatLimit),
		hasAccess: !isCloudBillingEnabled() || bypassBilling || hasCloudBillingAccess(billing),
		accessEndsAt: getCloudBillingAccessEndsAt(billing),
		trialStartedAt: billing?.trialStartedAt ?? null,
		trialEndsAt: billing?.trialEndsAt ?? null,
		currentPeriodStartsAt: billing?.currentPeriodStartsAt ?? null,
		currentPeriodEndsAt: billing?.currentPeriodEndsAt ?? null,
		cancellationScheduled: billing?.cancellationScheduled ?? false,
		hasDefaultPaymentMethod: billing?.hasDefaultPaymentMethod ?? false,
		stripeCustomerId: billing?.stripeCustomerId ?? null,
		stripeSubscriptionId: billing?.stripeSubscriptionId ?? null,
		updatedAt: billing?.billingUpdatedAt ?? null,
	};
}

export async function getOrganizationBillingDetail(orgId: string) {
	const organization = await billingQueries.getOrganizationWithBilling(orgId);
	if (!organization) {
		throw new HandlerError('NOT_FOUND', 'Organization not found');
	}
	const billing = toBillingSummary(organization, await loadBillingSummaryContext([orgId]));
	const stripeCustomerId = organization.billing?.stripeCustomerId;
	if (!isCloudBillingEnabled() || !organization.billing || !stripeCustomerId) {
		return { billing, stripe: null, stripeError: null };
	}
	try {
		const stripe = await loadOrganizationStripeDetail(organization.billing, stripeCustomerId);
		return { billing, stripe, stripeError: null };
	} catch (error) {
		return { billing, stripe: null, stripeError: describeStripeFailure('organization billing', error) };
	}
}

export async function getBillingOverview() {
	const [organizations, events, credits, summaryContext] = await Promise.all([
		backofficeBillingQueries.listOrganizationsWithBilling(),
		backofficeBillingQueries.listRecentStripeWebhookEvents(RECENT_EVENT_LIMIT),
		getCreditsOverview(),
		loadBillingSummaryContext(),
	]);
	const billingEnabled = isCloudBillingEnabled();
	return {
		billingEnabled,
		stripeMode: billingEnabled ? (stripeService.isStripeLiveMode() ? 'live' : 'test') : null,
		organizations: organizations.map(({ billing, creditBalanceMicroUsd, ...organization }) => ({
			...organization,
			creditBalanceMicroUsd: Number(creditBalanceMicroUsd ?? 0),
			billing: toBillingSummary({ ...organization, billing }, summaryContext),
		})),
		events,
		credits,
		...(billingEnabled ? await loadRevenue(organizations) : { revenue: null, stripeError: null }),
	};
}

function resolveEntitlement(
	bypassBilling: boolean,
	billing: DBOrganizationBilling | null,
	freeSeatLimit: number | null,
): { tier: CloudBillingTier; seatLimit: number | null } {
	if (bypassBilling || freeSeatLimit === null) {
		return { tier: 'bypass', seatLimit: null };
	}
	return resolveCloudEntitlement(billing, freeSeatLimit);
}

/** Mirrors `resolveSeatedUserIds`: deselected people never take a seat, the others fill seats up to the limit. */
function countReadOnlyUsers({ seatUserCount, deselectedUserCount }: OrganizationSeatUsage, seatLimit: number | null) {
	if (seatLimit === null) {
		return 0;
	}
	return seatUserCount - Math.min(seatLimit, seatUserCount - deselectedUserCount);
}

function billingState(bypassBilling: boolean, status: BillingStatus | null): BackofficeBillingState {
	switch (status) {
		case 'active':
			return 'paying';
		case 'trialing':
		case 'past_due':
		case 'paused':
		case 'unpaid':
		case 'incomplete':
			return status;
	}
	if (bypassBilling) {
		return 'bypassed';
	}
	return status ? 'churned' : 'none';
}

async function loadOrganizationStripeDetail(billing: DBOrganizationBilling, stripeCustomerId: string) {
	const subscriptionId = billing.stripeSubscriptionId;
	const [plan, invoices, upcomingInvoice] = await Promise.all([
		loadSubscriptionPlan(billing),
		stripeService.listCloudInvoices(stripeCustomerId),
		subscriptionId ? stripeService.getCloudUpcomingInvoice(subscriptionId).catch(() => null) : null,
	]);
	return {
		customerUrl: stripeService.stripeDashboardUrl(`customers/${stripeCustomerId}`),
		subscriptionUrl: subscriptionId ? stripeService.stripeDashboardUrl(`subscriptions/${subscriptionId}`) : null,
		plan,
		upcomingInvoice,
		invoices,
	};
}

async function loadSubscriptionPlan(billing: DBOrganizationBilling) {
	if (!billing.billingPlan || !billing.stripePriceId || !billing.stripeSubscriptionId) {
		return null;
	}
	const currency = await stripeService.getCloudSubscriptionCurrency(billing.stripeSubscriptionId);
	return stripeService.getCloudSubscriptionPlan(billing.stripePriceId, currency);
}

async function loadRevenue(organizations: OrganizationWithBillingRow[]) {
	const organizationsByCustomer = new Map(
		organizations.flatMap((organization) =>
			organization.billing?.stripeCustomerId
				? [[organization.billing.stripeCustomerId, organization] as const]
				: [],
		),
	);
	const belongsToOrganization = (item: { stripeCustomerId: string | null }) =>
		item.stripeCustomerId !== null && organizationsByCustomer.has(item.stripeCustomerId);
	try {
		const [invoices, subscriptions] = await Promise.all([
			stripeService.listStripeInvoicesCreatedSince(revenueWindowStart()),
			stripeService.listCurrentCloudSubscriptions(),
		]);
		const organizationInvoices = invoices.filter(belongsToOrganization);
		return {
			revenue: {
				...summarizeRevenue(organizationInvoices, subscriptions.filter(belongsToOrganization)),
				recentInvoices: organizationInvoices
					.filter((invoice) => invoice.status !== 'draft')
					.sort((left, right) => right.createdAt.getTime() - left.createdAt.getTime())
					.slice(0, RECENT_INVOICE_LIMIT)
					.map((invoice) => {
						const organization = organizationsByCustomer.get(invoice.stripeCustomerId!)!;
						return { ...invoice, orgId: organization.id, orgName: organization.name };
					}),
			},
			stripeError: null,
		};
	} catch (error) {
		return { revenue: null, stripeError: describeStripeFailure('billing overview', error) };
	}
}

function summarizeRevenue(invoices: StripeAccountInvoice[], subscriptions: CloudSubscriptionRevenue[]) {
	const paidInvoices = invoices.filter(
		(invoice): invoice is StripeAccountInvoice & { paidAt: Date } =>
			invoice.status === 'paid' && invoice.paidAt !== null,
	);
	const last30d = Date.now() - 30 * DAY_MS;
	const billedSubscriptions = subscriptions.filter(
		(subscription) => subscription.status === 'active' || subscription.status === 'past_due',
	);
	return {
		mrr: sumByCurrency(billedSubscriptions, (subscription) => subscription.monthlyAmount),
		trialMrr: sumByCurrency(
			subscriptions.filter((subscription) => subscription.status === 'trialing'),
			(subscription) => subscription.monthlyAmount,
		),
		collected30d: sumByCurrency(
			paidInvoices.filter((invoice) => invoice.paidAt.getTime() >= last30d),
			(invoice) => invoice.amountPaid,
		),
		collected12m: sumByCurrency(paidInvoices, (invoice) => invoice.amountPaid),
		monthly: revenueMonths().map((month) => ({
			month,
			amounts: sumByCurrency(
				paidInvoices.filter((invoice) => monthKey(invoice.paidAt) === month),
				(invoice) => invoice.amountPaid,
			),
		})),
	};
}

function sumByCurrency<T extends { currency: string }>(items: T[], amountOf: (item: T) => number): MoneyByCurrency {
	const totals: MoneyByCurrency = {};
	for (const item of items) {
		totals[item.currency] = (totals[item.currency] ?? 0) + amountOf(item);
	}
	return totals;
}

function revenueWindowStart(): Date {
	const now = new Date();
	return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - (REVENUE_MONTHS - 1), 1));
}

function revenueMonths(): string[] {
	const start = revenueWindowStart();
	return Array.from({ length: REVENUE_MONTHS }, (_, index) =>
		monthKey(new Date(Date.UTC(start.getUTCFullYear(), start.getUTCMonth() + index, 1))),
	);
}

function monthKey(date: Date): string {
	return date.toISOString().slice(0, 7);
}

function describeStripeFailure(action: string, error: unknown): string {
	const message = error instanceof Error ? error.message : String(error);
	logger.warn(`Backoffice Stripe ${action} failed: ${message}`, { source: 'system' });
	return message;
}
