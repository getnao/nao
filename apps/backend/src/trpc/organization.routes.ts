import { TRPCError } from '@trpc/server';
import { hashPassword } from 'better-auth/crypto';
import { z } from 'zod/v4';

import { env, isCloud } from '../env';
import * as accountQueries from '../queries/account.queries';
import * as orgQueries from '../queries/organization.queries';
import * as twoFactorQueries from '../queries/two-factor.queries';
import * as usageQueries from '../queries/usage.queries';
import * as userQueries from '../queries/user.queries';
import { emailService } from '../services/email';
import { addOrganizationMember, putOrganizationMember, removeOrganizationMember } from '../services/membership.service';
import { configureOrganizationSso, getOrganizationSso } from '../services/organization-sso.service';
import { addTeamMembers } from '../services/team-member';
import { ORG_ROLES, organizationSsoConfigInputSchema } from '../types/organization';
import { teamMembersInputSchema } from '../types/team-member';
import { LICENSE_ACTIVITY_WINDOW } from '../types/usage';
import { buildResetPasswordEmail, buildUserAddedEmail } from '../utils/email-builders';
import { isPublicEmailDomain, normalizeEmailDomains } from '../utils/utils';
import {
	assertCanManageUserAccount,
	assertCanRenameUser,
	assertOrganizationRolesAreEditable,
	protectedProcedure,
	resolveOrganizationMembership,
} from './trpc';

const orgAdminProcedure = protectedProcedure.use(async ({ ctx, next }) => {
	const membership = await resolveOrganizationMembership(
		ctx.user.id,
		ctx.selectedProjectId,
		ctx.selectedOrganizationId,
	);

	return next({ ctx: { org: membership.organization, orgRole: membership.role } });
});

const orgAdminOnlyProcedure = orgAdminProcedure.use(async ({ ctx, next }) => {
	if (ctx.orgRole !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only organization admins can perform this action' });
	}
	return next({ ctx });
});

const workspaceCleanupNoticeInput = z.object({ noticeId: z.uuid() });

export const organizationRoutes = {
	listForCurrentUser: protectedProcedure.query(async ({ ctx }) => {
		return orgQueries.listUserOrgMemberships(ctx.user.id);
	}),

	get: orgAdminProcedure.query(async ({ ctx }) => ({
		id: ctx.org.id,
		name: ctx.org.name,
		role: ctx.orgRole,
	})),

	getWorkspaceCleanupNotice: protectedProcedure
		.input(workspaceCleanupNoticeInput)
		.query(async ({ input, ctx }) => orgQueries.getWorkspaceCleanupNotice(input.noticeId, ctx.user.id)),

	cancelWorkspaceCleanup: protectedProcedure.input(workspaceCleanupNoticeInput).mutation(async ({ input, ctx }) => {
		if (!(await orgQueries.cancelWorkspaceCleanup(input.noticeId, ctx.user.id))) {
			throw new TRPCError({
				code: 'NOT_FOUND',
				message: 'No cancellable workspace cleanup notice was found.',
			});
		}
		return { cancelled: true };
	}),

	rename: orgAdminOnlyProcedure
		.input(z.object({ name: z.string().trim().min(1).max(100) }))
		.mutation(async ({ input, ctx }) => {
			await orgQueries.updateOrganizationName(ctx.org.id, input.name);
		}),

	getProjects: orgAdminProcedure.query(async ({ ctx }) => {
		return orgQueries.listOrgProjectsWithAccess(ctx.org.id, ctx.user.id);
	}),

	getMembers: orgAdminProcedure.query(async ({ ctx }) => {
		const members = await orgQueries.listOrgMembersWithUsers(ctx.org.id);
		const canSeeTwoFactor = ctx.orgRole === 'admin';
		return members.map((member) => ({
			...member,
			twoFactorEnabled: canSeeTwoFactor ? member.twoFactorEnabled : undefined,
		}));
	}),

	getTwoFactorPolicy: orgAdminProcedure.query(({ ctx }) => ({
		required: ctx.org.twoFactorRequired,
		emailCodes: ctx.org.twoFactorEmailCodes,
		emailAvailable: emailService.isEnabled(),
	})),

	updateTwoFactorPolicy: orgAdminOnlyProcedure
		.input(z.object({ required: z.boolean(), emailCodes: z.boolean() }))
		.mutation(async ({ input, ctx }) => {
			await twoFactorQueries.updateOrganizationPolicy(ctx.org.id, input);
		}),

	getUserCounts: orgAdminProcedure.query(async ({ ctx }) => {
		const [totalUsers, activeUsers] = await Promise.all([
			orgQueries.countOrgUsers(ctx.org.id),
			usageQueries.getOrgActiveUserCount(ctx.org.id, LICENSE_ACTIVITY_WINDOW),
		]);
		return { totalUsers, activeUsers };
	}),

	getSignInDomains: orgAdminProcedure.query(async ({ ctx }) => ({
		domains: normalizeEmailDomains(ctx.org.googleAuthDomains ?? ''),
	})),

	updateSignInDomains: orgAdminOnlyProcedure
		.input(z.object({ domains: z.array(z.string()) }))
		.mutation(async ({ input, ctx }) => {
			const requestedDomains = normalizeEmailDomains(input.domains.join(','));
			const existingDomains = normalizeEmailDomains(ctx.org.googleAuthDomains ?? '');

			// Newly added domains route future Google sign-ins to this org, so they require
			// proof of ownership. Removing a domain never needs a check.
			const addedDomains = requestedDomains.filter((domain) => !existingDomains.includes(domain));
			if (addedDomains.length > 0) {
				await assertDomainsClaimable(ctx.org.id, addedDomains);
			}

			await orgQueries.updateOrganizationEmailDomains(
				ctx.org.id,
				requestedDomains.length ? requestedDomains.join(',') : null,
			);
			return { domains: requestedDomains };
		}),

	getSso: orgAdminOnlyProcedure.query(async ({ ctx }) => (isCloud ? getOrganizationSso(ctx.org.id) : null)),

	configureSso: orgAdminOnlyProcedure
		.input(organizationSsoConfigInputSchema)
		.mutation(async ({ input, ctx }) => configureOrganizationSso(ctx.org.id, input)),

	updateMemberRole: orgAdminOnlyProcedure
		.input(z.object({ userId: z.string(), role: z.enum(ORG_ROLES) }))
		.mutation(async ({ input, ctx }) => {
			await assertOrganizationRolesAreEditable();
			await putOrganizationMember(ctx.org.id, input.userId, input.role, { addIfMissing: false });
		}),

	addMember: orgAdminOnlyProcedure
		.input(z.object({ members: teamMembersInputSchema }))
		.mutation(async ({ input, ctx }) => {
			const orgId = ctx.org.id;

			return addTeamMembers({
				members: input.members,
				checkExisting: async (userId) => !!(await orgQueries.getOrgMember(orgId, userId)),
				addMember: async (userId) => {
					await addOrganizationMember({ orgId, userId, role: env.DEFAULT_USER_ROLE });
				},
				buildEmail: (user, password) =>
					buildUserAddedEmail(user, ctx.org.name, 'organization', password, ctx.user.email),
			});
		}),

	modifyMember: orgAdminOnlyProcedure
		.input(
			z.object({
				userId: z.string(),
				name: z.string().optional(),
				newRole: z.enum(ORG_ROLES).optional(),
			}),
		)
		.mutation(async ({ input, ctx }) => {
			if (input.newRole) {
				await assertOrganizationRolesAreEditable();
			}

			const currentRole = await orgQueries.getUserRoleInOrg(ctx.org.id, input.userId);
			if (!currentRole) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'User is not a member of this organization.' });
			}

			const previousName = input.name ? await userQueries.getUserName(input.userId) : undefined;
			const shouldRename = !!input.name && input.name !== previousName;
			if (shouldRename) {
				await assertCanRenameUser(ctx.user.id, input.userId, ctx.org.id);
			}

			if (input.newRole && input.newRole !== currentRole) {
				await putOrganizationMember(ctx.org.id, input.userId, input.newRole);
			}

			if (shouldRename) {
				await userQueries.updateUser(input.userId, input.name!);
			}
		}),

	resetMemberPassword: orgAdminOnlyProcedure
		.input(z.object({ userId: z.string() }))
		.mutation(async ({ input, ctx }) => {
			if (isCloud) {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'Admin password resets are disabled in nao cloud.' });
			}

			const memberRole = await orgQueries.getUserRoleInOrg(ctx.org.id, input.userId);
			if (!memberRole) {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'User is not a member of this organization.' });
			}

			const account = await accountQueries.getAccountById(input.userId);
			if (!account || !account.password) {
				throw new TRPCError({
					code: 'NOT_FOUND',
					message: 'User account not found or user does not use password authentication.',
				});
			}

			const password = crypto.randomUUID().slice(0, 8);
			const hashedPassword = await hashPassword(password);
			await accountQueries.updateAccountPassword(account.id, hashedPassword, input.userId);

			const user = await userQueries.getUser({ id: input.userId });
			if (user) {
				await emailService.sendEmail(user.email, await buildResetPasswordEmail(user, ctx.org.name, password));
			}

			return { password };
		}),

	resetMemberTwoFactor: orgAdminOnlyProcedure
		.input(z.object({ userId: z.string() }))
		.mutation(async ({ input, ctx }) => {
			if (!(await orgQueries.getUserRoleInOrg(ctx.org.id, input.userId))) {
				throw new TRPCError({ code: 'FORBIDDEN', message: 'User is not a member of this organization.' });
			}
			await assertCanManageUserAccount(
				ctx.user.id,
				input.userId,
				ctx.org.id,
				'reset their two-factor authentication',
			);
			await twoFactorQueries.resetUserTwoFactor(input.userId);
		}),

	removeMember: orgAdminOnlyProcedure.input(z.object({ userId: z.string() })).mutation(async ({ input, ctx }) => {
		if (input.userId === ctx.user.id) {
			throw new TRPCError({ code: 'BAD_REQUEST', message: 'You cannot remove yourself from the organization.' });
		}

		await removeOrganizationMember(ctx.org.id, input.userId, { ignoreMissing: true });
	}),
};

/**
 * Cross-tenant guard for cloud sign-in domains. An organization may only claim a
 * domain it can prove it owns: the domain must not be a public email provider, the
 * org must already have a verified member on that domain, and no other org may have
 * claimed it. Self-hosted is single-tenant, so no proof is required there.
 */
async function assertDomainsClaimable(orgId: string, domains: string[]): Promise<void> {
	if (!isCloud) {
		return;
	}

	const verifiedDomains = await orgQueries.getVerifiedMemberEmailDomains(orgId);

	for (const domain of domains) {
		if (isPublicEmailDomain(domain)) {
			throw new TRPCError({
				code: 'BAD_REQUEST',
				message: `"${domain}" is a public email provider and can't be used for organization sign-in.`,
			});
		}
		if (!verifiedDomains.has(domain)) {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: `You can only add "${domain}" once this organization has a verified member with an @${domain} email address.`,
			});
		}
		if (await orgQueries.isEmailDomainClaimedByAnotherOrg(domain, orgId)) {
			throw new TRPCError({
				code: 'CONFLICT',
				message: `"${domain}" is already claimed by another organization.`,
			});
		}
	}
}
