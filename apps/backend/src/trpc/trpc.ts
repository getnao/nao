import type { UserRole } from '@nao/shared/types';
import { initTRPC, TRPCError } from '@trpc/server';
import type { CreateFastifyContextOptions } from '@trpc/server/adapters/fastify';
import superjson from 'superjson';

import { getMcpAppSession, getSession } from '../auth';
import { traceProcedure } from '../middleware/request-tracing';
import { getOrganizationBilling } from '../queries/billing.queries';
import * as orgQueries from '../queries/organization.queries';
import * as projectQueries from '../queries/project.queries';
import * as userQueries from '../queries/user.queries';
import {
	assertOrganizationCloudBillingAccess,
	assertProjectCloudBillingAccess,
	resolveSeatedProjectRole,
} from '../services/cloud-billing-access.service';
import { isOrganizationRoleMappingActive } from '../services/sso-group-mapping.service';
import { canSeeAdvancedSettings } from '../services/user-group-feature-access.service';
import { isTrialAvailable } from '../types/billing';
import { HandlerError } from '../utils/error';
import { isOpenProject } from '../utils/open-projects';
import { consumeRateLimit, type RateLimitBucket, RateLimitExceededError } from '../utils/rate-limiter';
import { parseCookieHeader } from '../utils/story-guest-cookie';
import { convertHeaders } from '../utils/utils';

export type Context = Awaited<ReturnType<typeof createContext>>;
export type MiddlewareFunction = Parameters<typeof t.procedure.use>[0];

export const createContext = async (opts: CreateFastifyContextOptions) => {
	const headers = convertHeaders(opts.req.headers);
	const session = await getSession(headers);
	const mcpAppSession = session ? null : await getMcpAppSession(headers);
	opts.req.actorUserId = session?.user.id ?? mcpAppSession?.user.id;
	return {
		session,
		mcpAppSession,
		selectedProjectId: mcpAppSession ? mcpAppSession.projectId : headers.get('x-nao-project-id'),
		selectedOrganizationId: mcpAppSession ? null : headers.get('x-nao-organization-id'),
		requestSpan: opts.req.requestSpan,
		clientIp: opts.req.ip,
		cookies: parseCookieHeader(typeof opts.req.headers.cookie === 'string' ? opts.req.headers.cookie : undefined),
		setCookie: (cookie: string) => {
			opts.res.header('Set-Cookie', cookie);
		},
	};
};

/**
 * What the MCP app session may call: `readsInMcpApp` opens the queries of a procedure or builder, `viewsInMcpApp` a
 * mutation that displaying a story needs, and `savesInMcpApp` an exact change the user makes to a story in the view.
 * Everything else refuses the session.
 */
type TrpcMeta = { readsInMcpApp?: boolean; viewsInMcpApp?: boolean; savesInMcpApp?: boolean };

/**
 * Initialization of tRPC backend
 * Should be done only once per backend!
 */
const t = initTRPC
	.context<Context>()
	.meta<TrpcMeta>()
	.create({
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
};

export function cloudBillingMiddleware<TContext, TInput = unknown>(
	resolveScope: (ctx: TContext, rawInput: TInput) => CloudBillingScope | null | Promise<CloudBillingScope | null>,
) {
	return t.middleware(async ({ ctx, getRawInput, next }) => {
		const scope = await resolveScope(ctx as TContext, (await getRawInput()) as TInput);
		if (!scope) {
			return next();
		}
		const userId = callerUserId(ctx as Context);
		if (scope.organizationId) {
			await assertOrganizationCloudBillingAccess(scope.organizationId, userId);
		} else if (scope.projectId) {
			await assertProjectCloudBillingAccess(scope.projectId, userId);
		} else {
			throw new TRPCError({ code: 'NOT_FOUND', message: 'Cloud billing organization was not found' });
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
	const userId = callerUserId(ctx);
	consumeTrpcRateLimit('trpc', userId ?? `ip:${ctx.clientIp}`, userId);
	return next();
});

export const publicProcedure = t.procedure.use(withProcedureSpan).use(withHandlerErrors).use(withCallRateLimit);

/** Limits a procedure further, on the key it names: the caller, their organization or the project. */
export function rateLimitedBy<TContext>(bucket: RateLimitBucket, keyOf: (ctx: TContext) => string) {
	return t.middleware(async ({ ctx, next }) => {
		consumeTrpcRateLimit(bucket, keyOf(ctx as TContext), callerUserId(ctx));
		return next();
	});
}

function callerUserId(ctx: Pick<Context, 'session' | 'mcpAppSession'>): string | undefined {
	return ctx.session?.user.id ?? ctx.mcpAppSession?.user.id;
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

const MCP_APP_REFUSED_MESSAGE = 'nao opened from a conversation cannot do this. Open nao to do it.';

/**
 * Accepts the MCP app session too, for the procedures marked in `TrpcMeta`. A procedure built on it
 * must call `assertInMcpAppProject` with the project of what it returns, since the app session reaches only the project
 * it was opened for.
 */
export const projectMemberProcedure = publicProcedure.use(async ({ ctx, type, meta, next }) => {
	const user = ctx.session?.user ?? ctx.mcpAppSession?.user;
	if (!user) {
		throw new TRPCError({ code: 'UNAUTHORIZED' });
	}
	if (ctx.session?.twoFactorSetupRequired ?? ctx.mcpAppSession?.twoFactorSetupRequired) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Set up two-factor authentication to continue.' });
	}
	if (ctx.mcpAppSession && !isOpenToMcpApp(type, meta)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: MCP_APP_REFUSED_MESSAGE });
	}

	return next({ ctx: { user } });
});

function isOpenToMcpApp(type: string, meta: TrpcMeta | undefined): boolean {
	if (type === 'mutation') {
		return meta?.viewsInMcpApp === true || meta?.savesInMcpApp === true;
	}
	return meta?.readsInMcpApp === true;
}

/** Answers "not found" for anything outside the MCP app session's project, so its ids do not leak either. */
export function assertInMcpAppProject(ctx: Pick<Context, 'mcpAppSession'>, projectId: string | null, label: string) {
	if (ctx.mcpAppSession && projectId !== ctx.mcpAppSession.projectId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `${label} not found.` });
	}
}

export const projectProtectedProcedure = projectMemberProcedure.use(async ({ ctx, type, next }) => {
	const isWrite = type === 'mutation';
	const project = await projectQueries.getProjectByUserId(ctx.user.id, ctx.selectedProjectId, {
		fallbackWhenInaccessible: !isWrite,
	});
	if (!project) {
		throw new TRPCError({
			code: 'BAD_REQUEST',
			message:
				isWrite && ctx.selectedProjectId
					? 'You no longer have access to the selected project. Reload the page and try again.'
					: 'No project configured',
		});
	}
	if (ctx.mcpAppSession && project.id !== ctx.mcpAppSession.projectId) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'This session only reaches the project it was opened for.' });
	}
	const userRole = await resolveSeatedProjectRole(
		project,
		ctx.user.id,
		await projectQueries.getUserRoleInProject(project.id, ctx.user.id),
	);

	return next({ ctx: { project, userRole } });
});

/** Builders whose queries the MCP app session may run, because displaying a story needs them. */
export const storyViewMemberProcedure = projectMemberProcedure.meta({ readsInMcpApp: true });
export const storyViewProjectProcedure = projectProtectedProcedure.meta({ readsInMcpApp: true });

const selectedProjectBillingMiddleware = cloudBillingMiddleware<{
	project: { id: string; orgId: string | null };
}>(({ project }) => ({ projectId: project.id, organizationId: project.orgId }));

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

export function assertCanRunStoredQuery(projectId: string, role: UserRole | null): void {
	if (!role) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'You do not have access to this project.' });
	}
	if (role === 'viewer' && !isOpenProject(projectId)) {
		throw new TRPCError({ code: 'FORBIDDEN', message: 'Viewers cannot perform this action' });
	}
}

export function resourceProjectProcedure<T extends { projectId: string }>(
	inputField: string,
	fetch: (id: string) => Promise<T | null>,
	label: string,
	checkAccess?: (resource: T, userId: string) => Promise<boolean>,
) {
	return projectMemberProcedure.use(async ({ ctx, getRawInput, next }) => {
		const rawInput = (await getRawInput()) as Record<string, unknown>;
		const resourceId = rawInput[inputField];
		if (typeof resourceId !== 'string') {
			throw new TRPCError({ code: 'BAD_REQUEST', message: `${inputField} is required.` });
		}

		const resource = await fetch(resourceId);
		if (!resource) {
			throw new TRPCError({ code: 'NOT_FOUND', message: `${label} not found.` });
		}
		if (ctx.mcpAppSession && resource.projectId !== ctx.mcpAppSession.projectId) {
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
	const membership = await resolveOrganizationMembership(
		ctx.user.id,
		ctx.selectedProjectId,
		ctx.selectedOrganizationId,
	);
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
		await assertOwnsResource(getOwnerId, resourceName, await getRawInput(), ctx.user.id);
		return next({ ctx });
	});
}

/**
 * Like `ownedResourceProcedure`, and open to the MCP app session, so it must check the resource's project too. The app
 * session gets "not found" for what another user owns, so it cannot tell which ids exist.
 */
export function memberOwnedResourceProcedure(
	getOwnerId: (resourceId: string) => Promise<string | undefined>,
	resourceName: string,
) {
	return projectMemberProcedure.use(async ({ ctx, getRawInput, next }) => {
		const notOwnedCode = ctx.mcpAppSession ? 'NOT_FOUND' : 'FORBIDDEN';
		await assertOwnsResource(getOwnerId, resourceName, await getRawInput(), ctx.user.id, notOwnedCode);
		return next({ ctx });
	});
}

async function assertOwnsResource(
	getOwnerId: (resourceId: string) => Promise<string | undefined>,
	resourceName: string,
	rawInput: unknown,
	userId: string,
	notOwnedCode: 'FORBIDDEN' | 'NOT_FOUND' = 'FORBIDDEN',
) {
	const resourceId = (rawInput as Record<string, unknown>)[`${resourceName}Id`];
	if (typeof resourceId !== 'string') {
		throw new TRPCError({ code: 'BAD_REQUEST', message: `${resourceName}Id is required.` });
	}
	const ownerId = await getOwnerId(resourceId);
	if (!ownerId) {
		throw new TRPCError({ code: 'NOT_FOUND', message: `${resourceName} not found.` });
	}
	if (ownerId !== userId) {
		throw notOwnedCode === 'NOT_FOUND'
			? new TRPCError({ code: 'NOT_FOUND', message: `${resourceName} not found.` })
			: new TRPCError({ code: 'FORBIDDEN', message: `You are not authorized to modify this ${resourceName}.` });
	}
}
