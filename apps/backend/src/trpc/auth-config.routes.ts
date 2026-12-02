import { TRPCError } from '@trpc/server';
import { z } from 'zod/v4';

import { updateAuth } from '../auth';
import { env, isCloud } from '../env';
import * as orgQueries from '../queries/organization.queries';
import * as projectQueries from '../queries/project.queries';
import { emailService } from '../services/email';
import { isGithubSsoEnabled } from '../services/github';
import { isGitlabSsoEnabled } from '../services/gitlab';
import { isJwtAuthConfigured } from '../services/jwt-auth.service';
import { hasFeature, LICENSE_FEATURES } from '../services/license.service';
import { isMicrosoftConfigured } from '../services/microsoft-auth.service';
import { getOidcProviderId, isOidcConfigured } from '../services/oidc-auth.service';
import {
	inspectSsoToken,
	isJwtOrganizationRoleMappingActive,
	isMicrosoftOrganizationRoleMappingActive,
	isOidcOrganizationRoleMappingActive,
	isOrganizationRoleMappingActive,
} from '../services/sso-group-mapping.service';
import { adminProtectedProcedure, assertCanManageUserAccount, publicProcedure } from './trpc';

export const authConfigRoutes = {
	sso: {
		getStatus: publicProcedure.query(async () => {
			const organizationRolesManagedByIdp = await isOrganizationRoleMappingActive();
			if (!organizationRolesManagedByIdp) {
				return { organizationRolesManagedByIdp, providerName: 'SSO' };
			}
			const [oidcManaged, microsoftManaged] = await Promise.all([
				isOidcOrganizationRoleMappingActive(),
				isMicrosoftOrganizationRoleMappingActive(),
			]);
			return {
				organizationRolesManagedByIdp,
				providerName: microsoftManaged
					? oidcManaged
						? 'SSO'
						: 'Microsoft Entra'
					: (env.OIDC_PROVIDER_NAME ?? 'SSO'),
			};
		}),
	},
	google: {
		isSetup: publicProcedure.query(async () => {
			// Cloud uses a single deployment-level credential; org membership is then
			// resolved from the user's email domain after sign-in.
			if (isCloud) {
				return !!(env.GOOGLE_CLIENT_ID && env.GOOGLE_CLIENT_SECRET);
			}
			const config = await orgQueries.getGoogleConfig();
			return !!(config.clientId && config.clientSecret);
		}),
		getSettings: adminProtectedProcedure.query(async ({ ctx }) => {
			if (!ctx.project.orgId) {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'No organization found for project' });
			}
			const config = await orgQueries.getGoogleConfigForOrganization(ctx.project.orgId, !isCloud);
			return { ...config };
		}),
		updateSettings: adminProtectedProcedure
			.input(
				z.object({
					clientId: z.string(),
					clientSecret: z.string(),
					authDomains: z.string(),
				}),
			)
			.mutation(async ({ input, ctx }) => {
				if (isCloud) {
					throw new TRPCError({
						code: 'FORBIDDEN',
						message: 'Google SSO settings are managed at the deployment level in cloud mode.',
					});
				}
				if (!ctx.project.orgId) {
					throw new TRPCError({ code: 'NOT_FOUND', message: 'No organization found for project' });
				}
				const org = await orgQueries.getOrganizationById(ctx.project.orgId);
				if (!org) {
					throw new TRPCError({ code: 'NOT_FOUND', message: 'No organization found' });
				}
				await orgQueries.updateGoogleSettings(org.id, {
					googleClientId: input.clientId || org.googleClientId,
					googleClientSecret: input.clientSecret || org.googleClientSecret,
					googleAuthDomains: input.authDomains || null,
				});
				updateAuth();
				return { success: true };
			}),
	},
	github: {
		isSetup: publicProcedure.query(() => isGithubSsoEnabled()),
	},
	gitlab: {
		isSetup: publicProcedure.query(() => isGitlabSsoEnabled()),
	},
	microsoft: {
		isSetup: publicProcedure.query(async () => {
			if (!(await hasFeature(LICENSE_FEATURES.sso))) {
				return false;
			}
			return isMicrosoftConfigured();
		}),
	},
	oidc: {
		getConfig: publicProcedure.query(async () => {
			if (!(await hasFeature(LICENSE_FEATURES.sso))) {
				return null;
			}
			if (!isOidcConfigured()) {
				return null;
			}
			return {
				providerId: getOidcProviderId(),
				providerName: env.OIDC_PROVIDER_NAME ?? 'SSO',
				organizationRolesManagedByIdp: await isOidcOrganizationRoleMappingActive(),
			};
		}),
		inspectToken: adminProtectedProcedure
			.input(z.object({ userId: z.string().optional() }))
			.query(async ({ input, ctx }) => {
				if (!(await hasFeature(LICENSE_FEATURES.sso)) || !isOidcConfigured()) {
					throw new TRPCError({ code: 'FORBIDDEN', message: 'OIDC single sign-on is not configured.' });
				}
				const targetUserId = input.userId ?? ctx.user.id;
				if (
					targetUserId !== ctx.user.id &&
					!(await projectQueries.getUserRoleInProject(ctx.project.id, targetUserId))
				) {
					throw new TRPCError({ code: 'FORBIDDEN', message: 'User is not a member of this project' });
				}
				await assertCanManageUserAccount(
					ctx.user.id,
					targetUserId,
					ctx.project.orgId,
					'inspect their sign-in token',
				);
				return inspectSsoToken(targetUserId);
			}),
	},
	jwt: {
		getConfig: publicProcedure.query(async () => {
			if (!isJwtAuthConfigured() || !(await hasFeature(LICENSE_FEATURES.sso))) {
				return null;
			}
			return { organizationRolesManagedByIdp: await isJwtOrganizationRoleMappingActive() };
		}),
	},
	smtp: {
		isSetup: publicProcedure.query(() => emailService.isEnabled()),
	},
};
