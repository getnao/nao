import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import * as orgQueries from '../queries/organization.queries';
import * as projectQueries from '../queries/project.queries';
import { organizationProtectedProcedure, protectedProcedure, resolveOrganizationMembership } from '../trpc/trpc';
import {
	generateOrgWrapped,
	getMemberWrappedDeck,
	getOrgWrappedOverview,
	getWrappedAvailability,
	getWrappedDeck,
	regenerateOrgWrapped,
} from './deck.service';
import { getWrappedSummary } from './summary.service';
import { updateOrganizationWrappedEnabled } from './wrapped.queries';

const wrappedAdminProcedure = organizationProtectedProcedure.use(({ ctx, next }) => {
	if (ctx.orgRole !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only organization admins can manage Analysed.' });
	}
	return next({ ctx });
});

/** Like the org procedure, but people added to a project only, with no org membership, reach it through that project. */
const wrappedMemberProcedure = protectedProcedure.use(async ({ ctx, next }) => {
	const organization = await resolveWrappedOrganization(
		ctx.user.id,
		ctx.selectedProjectId,
		ctx.selectedOrganizationId,
	);
	return next({ ctx: { organization } });
});

const timeZoneInput = z.object({ timeZone: z.string().max(64) });

export const wrappedRoutes = {
	getAvailability: wrappedMemberProcedure.query(({ ctx }) => getWrappedAvailability(ctx.organization, ctx.user.id)),

	setEnabled: wrappedAdminProcedure.input(z.object({ enabled: z.boolean() })).mutation(async ({ ctx, input }) => {
		const { canToggle } = await getWrappedAvailability(ctx.organization, ctx.user.id);
		if (!canToggle) {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: 'Turning Analysed off requires an Enterprise license.',
			});
		}
		await updateOrganizationWrappedEnabled(ctx.organization.id, input.enabled);
	}),

	getDeck: wrappedMemberProcedure.input(timeZoneInput).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		const deck = await getWrappedDeck(ctx.organization.id, ctx.user.id, input.timeZone);
		if (!deck) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'You have no Analysed this year.' });
		}
		return deck;
	}),

	/** Writes the member's closing card on their first open; each member only ever writes their own. */
	getSummary: wrappedMemberProcedure.input(timeZoneInput).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		return getWrappedSummary(ctx.organization.id, ctx.user.id, input.timeZone);
	}),

	getOverview: wrappedAdminProcedure.query(async ({ ctx }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		return getOrgWrappedOverview(ctx.organization.id);
	}),

	generate: wrappedAdminProcedure.input(timeZoneInput).mutation(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		await generateOrgWrapped(ctx.organization.id, input.timeZone);
	}),

	getMemberDeck: wrappedAdminProcedure.input(z.object({ userId: z.string() })).query(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		const deck = await getMemberWrappedDeck(ctx.organization.id, input.userId);
		if (!deck) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'This member has no Analysed this year.' });
		}
		return deck;
	}),

	regenerate: wrappedAdminProcedure.input(timeZoneInput).mutation(async ({ ctx, input }) => {
		await assertWrappedEnabled(ctx.organization, ctx.user.id);
		await regenerateOrgWrapped(ctx.organization.id, input.timeZone);
	}),
};

async function assertWrappedEnabled(organization: { id: string; wrappedEnabled: boolean }, userId: string) {
	const { enabled } = await getWrappedAvailability(organization, userId);
	if (!enabled) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Analysed is turned off for your organization.' });
	}
}

async function resolveWrappedOrganization(
	userId: string,
	selectedProjectId: string | null,
	selectedOrganizationId: string | null,
) {
	try {
		return (await resolveOrganizationMembership(userId, selectedProjectId, selectedOrganizationId)).organization;
	} catch (error) {
		const organization = isMissingMembership(error)
			? await findProjectOrganization(userId, selectedProjectId)
			: null;
		if (!organization) {
			throw error;
		}
		return organization;
	}
}

async function findProjectOrganization(userId: string, selectedProjectId: string | null) {
	const project = await projectQueries.getProjectByUserId(userId, selectedProjectId, {
		fallbackWhenInaccessible: false,
	});
	const organization = project?.orgId ? await orgQueries.getOrganizationById(project.orgId) : null;
	return organization && !organization.deactivatedAt ? organization : null;
}

function isMissingMembership(error: unknown): boolean {
	return error instanceof TRPCError && error.code === 'NOT_FOUND';
}
