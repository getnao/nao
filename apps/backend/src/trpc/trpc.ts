import type { UserRole } from '@nao/shared/types';
import { initTRPC, TRPCError } from '@trpc/server';
import type { CreateFastifyContextOptions } from '@trpc/server/adapters/fastify';
import superjson from 'superjson';

import { getSession } from '../auth';
import type { DBProject } from '../db/abstractSchema';
import { isCloudBillingEnabled } from '../env';
import { traceProcedure } from '../middleware/request-tracing';
import { getOrganizationBilling } from '../queries/billing.queries';
import * as orgQueries from '../queries/organization.queries';
import * as projectQueries from '../queries/project.queries';
import * as userQueries from '../queries/user.queries';
import {
	assertOrganizationCloudBillingAccess,
	assertProjectCloudBillingAccess,
	assertProjectUserHasSeat,
	resolveSeatedProjectRole,
} from '../services/cloud-billing-access.service';
import { isOrganizationRoleMappingActive } from '../services/sso-group-mapping.service';
import { canSeeAdvancedSettings } from '../services/user-group-feature-access.service';
import { isTrialAvailable } from '../types/billing';
import { HandlerError } from '../utils/error';
import { consumeRateLimit, type RateLimitBucket, RateLimitExceededError } from '../utils/rate-limiter';
import { convertHeaders } from '../utils/utils';

type ResolvedProjectContext = {
	project: DBProject;
	userRole: UserRole | null;
	projectActiveVerified: boolean;
};

interface TrpcRequestCache {
	projectByWriteMode: Map<boolean, Promise<ResolvedProjectContext>>;
	billingChecks: Map<string, Promise<void>>;
	orgMembership?: Promise<Awaited<ReturnType<typeof resolveOrganizationMembership>>>;
}

export type Context = Awaited<ReturnType<typeof createContext>>;
export type MiddlewareFunction = Parameters<typeof t.procedure.use>[0];

export const createContext = async (opts: CreateFastifyContextOptions) => {
	const headers = convertHeaders(opts.req.headers);
	const session = await getSession(headers);
	opts.req.actorUserId = session?.user.id;
	const requestCache: TrpcRequestCache = {
		projectByWriteMode: new Map(),
		billingChecks: new Map(),
	};
	return {
		session,
		selectedProjectId: headers.get('x-nao-project-id'),
		selectedOrganizationId: headers.get('x-nao-organization-id'),
		requestSpan: opts.req.requestSpan,
		clientIp: opts.req.ip,
		_requestCache: requestCache,
	};
};

/**
 * Initialization of tRPC backend
 * Should be done only once per backend!
 */
const t = initTRPC.context<Context>().create({
	transformer: superjson,
	errorFormatter({ shape, error }) {
		const cause = error.cause as (Error & Record<string, unknown>) | undefined;
		const conflictingProjectName =
			typeof cause?.conflictingProjectName === 'string' ? cause.conflictingProjectName : undefined;
		return {
			...shape,
			data: {
				...shape.data,
				...(conflictingProjectName ? { conflictingProjectName } : {}),
			},
		};
	},
});

export const router = t.router;

type CloudBillingScope = {
	projectId?: string;
	organizationId?: string | null;
	activeVerified?: boolean;
};

export function cloudBillingMiddleware<TContext, TInput = unknown>(
	resolveScope: (ctx: TContext, rawInput: TInput) => CloudBillingScope | null | Promise<CloudBillingScope | null>,
) {
	return t.middleware(async ({ ctx, getRawInput, next }) => {
		const scope = await resolveScope(ctx as TContext, (await getRawInput()) as TInput);
		if (!scope) {
			return next();
		}
		const userId = (ctx as Partial<Context>).session?.user.id;
		const cache = (ctx as Partial<Context>)._requestCache?.billingChecks;
		const cacheKey = `${scope.organizationId ?? ''}:${scope.projectId ?? ''}:${userId ?? ''}:${scope.activeVerified ? '1' : '0'}`;

		const runCheck = async () => {
			if (scope.activeVerified && scope.projectId && scope.organizationId) {
				if (isCloudBillingEnabled() && userId) {
					await assertProjectUserHasSeat({ id: scope.projectId, orgId: scope.organizationId }, userId);
				}
				return;
			}
			if (scope.organizationId) {
				await assertOrganizationCloudBillingAccess(scope.organizationId, userId);
			} else if (scope.projectId) {
				await assertProjectCloudBillingAccess(scope.projectId, userId);
			} else {
				throw new TRPCError({ code: 'NOT_FOUND', message: 'Cloud billing organization was not found' });
			}
		};

		if (cache) {
			let pending = cache.get(cacheKey);
			if (!pending) {
				pending = runCheck();
				cache.set(cacheKey, pending);
			}
			await pending;
		} else {
			await runCheck();
		}
		return next({ ctx: { billingAccessVerifiedProjectId: scope.projectId } });
	});
}

/** tRPC hands back what the next middlewares throw as an internal error result, with the thrown error as its cause. */
const withHandlerErrors = t.middleware(async ({ next }) => {
	const result = await next();
	const cause = result.ok ? null : result.error.cause;
	if (cause instanceof HandlerError) {
		throw new TRPCError({ code: cause.codeMessage, message: cause.message, cause });
	}
	return result;
});

const withProcedureSpan = t.middleware(async ({ ctx, path, next }) => {
	return traceProcedure(ctx.requestSpan, path, next);
});

/** Every call counts, signed in or not, so a script cannot sweep the API anonymously either. */
const withCallRateLimit = t.middleware(async ({ ctx, next }) => {
	const userId = ctx.session?.user.id;
	consumeTrpcRateLimit('trpc', userId ?? `ip:${ctx.clientIp}`, userId);
	return next();
});

export const publicProcedure = t.procedure.use(withProcedureSpan).use(withHandlerErrors).use(withCallRateLimit);

/** Limits a procedure further, on the key it names: the caller, their organization or the project. */
export function rateLimitedBy<TContext>(bucket: RateLimitBucket, keyOf: (ctx: TContext) => string) {
	return t.middleware(async ({ ctx, next }) => {
		consumeTrpcRateLimit(bucket, keyOf(ctx as TContext), ctx.session?.user.id);
		return next();
	});
}

/** Thrown as a TRPCError, since `next()` hands a failure back as a result that withHandlerErrors never catches. */
function consumeTrpcRateLimit(bucket: RateLimitBucket, key: string, userId: string | undefined): void {
	try {
		consumeRateLimit(bucket, key, userId);
	} catch (error) {
		if (error instanceof RateLimitExceededError) {
			throw new TRPCError({ code: 'TOO_MANY_REQUESTS', message: error.message, cause: error });
		}
		throw error;
	}
}

/** Signed in, and still reachable by members who must set up two-factor authentication first. */
export const sessionProcedure = publicProcedure.use(async ({ ctx, next }) => {
	if (!ctx.session?.user) {
		throw new TRPCError({ code: 'UNAUTHORIZED' });
	}

	return next({ ctx: { user: ctx.session.user } });
});

export const protectedProcedure = sessionProcedure.use(async ({ ctx, next }) => {
	if (ctx.session?.twoFactorSetupRequired) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Set up two-factor authentication to continue.' });
	}

	return next();
});

export async function resolveOrganizationMembership(
	userId: string,
	selectedProjectId: string | null,
	selectedOrganizationId?: string | null,
) {
	if (selectedOrganizationId) {
		const membership = await orgQueries.getUserOrgMembership(userId, selectedOrganizationId);
		if (!membership) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'You are not a member of any organization' });
		}
		return membership;
	}

	if (selectedProjectId) {
		const membership = await orgQueries.getUserOrgMembershipByProject(userId, selectedProjectId);
		if (!membership) {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Selected project organization was not found' });
		}
		return membership;
	}

	const membership = await orgQueries.getUserOrgMembership(userId);
	if (!membership) {
		throw new TRPCError({ code: 'NOT_FOUND', message: 'You are not a member of any organization' });
	}
	return membership;
}

async function loadProjectContextForRequest(
	userId: string,
	selectedProjectId: string | null,
	isWrite: boolean,
): Promise<ResolvedProjectContext> {
	let project: DBProject | null;
	let rawRole: UserRole | null;
	let projectActiveVerified = false;

	if (
		Object.prototype.hasOwnProperty.call(projectQueries, 'getProjectWithRoleForUser') &&
		typeof projectQueries.getProjectWithRoleForUser === 'function'
	) {
		const resolved = await projectQueries.getProjectWithRoleForUser(userId, selectedProjectId, {
			fallbackWhenInaccessible: !isWrite,
		});
		project = resolved?.project ?? null;
		rawRole = resolved?.userRole ?? null;
		projectActiveVerified = resolved !== null;
	} else {
		project = await projectQueries.getProjectByUserId(userId, selectedProjectId, {
			fallbackWhenInaccessible: !isWrite,
		});
		rawRole = project ? await projectQueries.getUserRoleInProject(project.id, userId) : null;
	}

	if (!project) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message:
				isWrite && selectedProjectId
					? 'You no longer have access to the selected project. Reload the page and try again.'
					: 'No project configured',
		});
	}

	const userRole = await resolveSeatedProjectRole(project, userId, rawRole);
	return { project, userRole, projectActiveVerified };
}

export const projectProtectedProcedure = protectedProcedure.use(async ({ ctx, type, next }) => {
	const isWrite = type === 'mutation';
	const cache = (ctx as Partial<Context>)._requestCache?.projectByWriteMode;

	let resolved: ResolvedProjectContext;
	if (cache) {
		let pending = cache.get(isWrite);
		if (!pending) {
			pending = loadProjectContextForRequest(ctx.user.id, ctx.selectedProjectId, isWrite);
			cache.set(isWrite, pending);
		}
		resolved = await pending;
	} else {
		resolved = await loadProjectContextForRequest(ctx.user.id, ctx.selectedProjectId, isWrite);
	}

	return next({
		ctx: {
			project: resolved.project,
			userRole: resolved.userRole,
			projectActiveVerified: resolved.projectActiveVerified,
		},
	});
});

const selectedProjectBillingMiddleware = cloudBillingMiddleware<{
	project: { id: string; orgId: string | null };
	projectActiveVerified?: boolean;
}>(({ project, projectActiveVerified }) => ({
	projectId: project.id,
	organizationId: project.orgId,
	activeVerified: projectActiveVerified,
}));

export const cloudBillingProjectProcedure = projectProtectedProcedure.use(selectedProjectBillingMiddleware);

/** Grants project access to admins, users, and context admins. */
export const nonViewerProtectedProcedure = projectProtectedProcedure.use(async ({ ctx, next }) => {
	if (ctx.userRole !== 'admin' && ctx.userRole !== 'user' && ctx.userRole !== 'context_admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot access this resource' });
	}

	return next({ ctx });
});

export const cloudBillingNonViewerProcedure = nonViewerProtectedProcedure.use(selectedProjectBillingMiddleware);

export const canSendProcedure = projectProtectedProcedure.use(async ({ ctx, next }) => {
	if (ctx.userRole !== 'admin' && ctx.userRole !== 'user' && ctx.userRole !== 'context_admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot perform this action' });
	}

	return next({ ctx });
});

export const cloudBillingCanSendProcedure = canSendProcedure.use(selectedProjectBillingMiddleware);

export function resourceProjectProcedure<T extends { projectId: string }>(
	inputField: string,
	fetch: (id: string) => Promise<T | null>,
	label: string,
	checkAccess?: (resource: T, userId: string) => Promise<boolean>,
) {
	return protectedProcedure.use(async ({ ctx, getRawInput, next }) => {
		const rawInput = (await getRawInput()) as Record<string, unknown>;
		const resourceId = rawInput[inputField];
		if (typeof resourceId !== 'string') {
			throw new TRPCError({ code: 'BAD_REQUEST', message: `${inputField} is required.` });
		}

		const resource = await fetch(resourceId);
		if (!resource) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `${label} not found.` });
		}

		const userRole = await resolveSeatedProjectRole(
			resource.projectId,
			ctx.user.id,
			await projectQueries.getUserRoleInProject(resource.projectId, ctx.user.id),
		);
		if (!userRole) {
			throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this project.' });
		}

		if (checkAccess) {
			const canAccess = await checkAccess(resource, ctx.user.id);
			if (!canAccess) {
				throw new TRPCError({
					code: 'FORBIDDEN',
					message: `You do not have access to this ${label.toLowerCase()}.`,
				});
			}
		}

		return next({ ctx: { resource, userRole } });
	});
}

export const adminProtectedProcedure = projectProtectedProcedure.use(async ({ ctx, next }) => {
	if (ctx.userRole !== 'admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only admins can perform this action' });
	}

	return next({ ctx: { project: ctx.project, userRole: ctx.userRole } });
});

export const cloudBillingAdminProcedure = adminProtectedProcedure.use(selectedProjectBillingMiddleware);

/**
 * Grants access to admins and context admins. Context admins use nao like regular users but
 * additionally manage observability surfaces: chat replay and context recommendations.
 */
export const contextAdminProtectedProcedure = projectProtectedProcedure.use(async ({ ctx, next }) => {
	if (ctx.userRole !== 'admin' && ctx.userRole !== 'context_admin') {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Only admins or context admins can perform this action' });
	}

	return next({ ctx: { project: ctx.project, userRole: ctx.userRole } });
});

export const cloudBillingContextAdminProcedure = contextAdminProtectedProcedure.use(selectedProjectBillingMiddleware);

/** Grants the settings pages beyond the user's own account: the User role needs a group showing all settings. */
export const advancedSettingsProtectedProcedure = projectProtectedProcedure.use(async ({ ctx, next }) => {
	if (!(await canSeeAdvancedSettings(ctx.project.id, ctx.user.id, ctx.userRole))) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Advanced settings are not enabled for your user group.' });
	}

	return next({ ctx });
});

export const organizationProtectedProcedure = protectedProcedure.use(async ({ ctx, next }) => {
	const cache = (ctx as Partial<Context>)._requestCache;
	const membership = cache
		? await (cache.orgMembership ??= resolveOrganizationMembership(
				ctx.user.id,
				ctx.selectedProjectId,
				ctx.selectedOrganizationId,
			))
		: await resolveOrganizationMembership(ctx.user.id, ctx.selectedProjectId, ctx.selectedOrganizationId);
	return next({ ctx: { organization: membership.organization, orgRole: membership.role } });
});

export const cloudBillingProjectImportProcedure = organizationProtectedProcedure.use(async ({ ctx, next }) => {
	if (await projectQueries.organizationHasProjects(ctx.organization.id)) {
		const billing = await getOrganizationBilling(ctx.organization.id);
		if (!isTrialAvailable(billing)) {
			await assertOrganizationCloudBillingAccess(ctx.organization.id, ctx.user.id);
		}
	}
	return next({ ctx });
});

/** Organization roles mapped from identity provider groups are re-applied on every sign-in. */
export async function assertOrganizationRolesAreEditable(): Promise<void> {
	if (await isOrganizationRoleMappingActive()) {
		throw new TRPCError({
			code: 'FORBIDDEN',
			message: 'Organization roles are managed by your identity provider and cannot be changed here.',
		});
	}
}

/**
 * Account-wide user data (name, messaging linking code, SSO token) is shared by every organization the
 * user belongs to, so an admin may only act on it when the user belongs to nothing outside the admin's
 * organization. Everyone can act on their own account.
 */
export async function assertCanManageUserAccount(
	actorUserId: string,
	targetUserId: string,
	orgId: string | null,
	action: string,
) {
	if (actorUserId === targetUserId || (await userQueries.isUserConfinedToOrganization(targetUserId, orgId))) {
		return;
	}
	throw new TRPCError({
		code: 'FORBIDDEN',
		message: `This user also belongs to another organization, so only they can ${action}.`,
	});
}

export async function assertCanRenameUser(actorUserId: string, targetUserId: string, orgId: string | null) {
	await assertCanManageUserAccount(actorUserId, targetUserId, orgId, 'change their name');
}

export function ownedResourceProcedure(
	getOwnerId: (resourceId: string) => Promise<string | undefined>,
	resourceName: string,
) {
	return protectedProcedure.use(async ({ ctx, getRawInput, next }) => {
		const rawInput = (await getRawInput()) as Record<string, unknown>;
		const resourceId = rawInput[`${resourceName}Id`];
		if (typeof resourceId !== 'string') {
			throw new TRPCError({ code: 'BAD_REQUEST', message: `${resourceName}Id is required.` });
		}

		const ownerId = await getOwnerId(resourceId);
		if (!ownerId) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `${resourceName} not found.` });
		}
		if (ownerId !== ctx.user.id) {
			throw new TRPCError({
				code: 'FORBIDDEN',
				message: `You are not authorized to modify this ${resourceName}.`,
			});
		}

		return next({ ctx });
	});
}
