import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { env } from '../env';
import * as orgQueries from '../queries/organization.queries';
import {
	generateOrgWrapped,
	getMemberWrappedDeck,
	getOrgWrappedOverview,
	getWrappedAvailability,
	getWrappedDeck,
	resetOrgWrapped,
} from '../services/wrapped-deck.service';
import { getWrappedSummary } from '../services/wrapped-summary.service';
import { organizationProtectedProcedure } from './trpc';

const wrappedAdminProcedure = organizationProtectedProcedure.use(({ ctx, next }) => {
	if (ctx.orgRole !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only organization admins can manage Wrapped.' });
	}
	return next({ ctx });
});

const timeZoneInput = z.object({ timeZone: z.string().max(64) });

export const wrappedRoutes = {
	getAvailability: organizationProtectedProcedure.query(({ ctx }) =>
		getWrappedAvailability(ctx.organization, ctx.user.id),
	),

	setEnabled: wrappedAdminProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
		const { canToggle } = await getWrappedAvailability(ctx.organization, ctx.user.id);
		if (!canToggle) {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: 'Turning Wrapped off requires an Enterprise license.',
			});
		}
		await orgQueries.updateOrganizationWrappedEnabled(ctx.organization.id, input.enabled);
	}),

	getDeck: organizationProtectedProcedure.input(timeZoneInput).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		const deck = await getWrappedDeck(ctx.organization.id, ctx.user.id, input.timeZone);
		if (!deck) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'You have no Wrapped this year.' });
		}
		return deck;
	}),

	/** Writes the member's closing card on their first open; each member only ever writes their own. */
	getSummary: organizationProtectedProcedure.input(timeZoneInput).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		return getWrappedSummary(ctx.organization.id, ctx.user.id, input.timeZone);
	}),

	getOverview: wrappedAdminProcedure.query(({ ctx }) => getOrgWrappedOverview(ctx.organization.id)),

	generate: wrappedAdminProcedure
		.input(timeZoneInput)
		.mutation(({ ctx, input }) => generateOrgWrapped(ctx.organization.id, input.timeZone)),

	getMemberDeck: wrappedAdminProcedure.input(z.object({ userId: z.string() })).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		const deck = await getMemberWrappedDeck(ctx.organization.id, input.userId);
		if (!deck) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'This member has no Wrapped this year.' });
		}
		return deck;
	}),

	/** Dev only: in production a frozen Wrapped never changes. */
	reset: wrappedAdminProcedure.mutation(async ({ ctx }) => {
		if (env.MODE !== 'dev') {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Resetting Wrapped only works in dev mode.' });
		}
		await resetOrgWrapped(ctx.organization.id);
	}),
};

async function assertWrappedEnabled(organization: { id: string; wrappedEnabled: boolean }, userId: string) {
	const { enabled } = await getWrappedAvailability(organization, userId);
	if (!enabled) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Wrapped is turned off for your organization.' });
	}
}
