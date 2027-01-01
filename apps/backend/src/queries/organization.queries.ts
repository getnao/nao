import type { MemberStatus, UserRole } from '@nao/shared/types';
import { and, asc, count, eq, exists, gt, inArray, isNotNull, isNull, lte, not, or, type SQL, sql } from 'drizzle-orm';

import s, { DBOrganization, DBOrgMember, NewOrganization, NewOrgMember } from '../db/abstractSchema';
import { db, type DBExecutor } from '../db/db';
import { lockForNoKeyUpdate } from '../db/lock-for-update';
import { rows, runStepsInTransaction, type Steps, write } from '../db/query-steps';
import { env } from '../env';
import { getActiveProjectPaths } from '../services/multi-project.service';
import { OrgRole } from '../types/organization';
import { getConfiguredProjectPaths, getProjectNameFromPath } from '../utils/project-paths';
import { isDomainCoveredBy } from '../utils/utils';
import { organizationHasLivePaidSubscription } from './billing.queries';
import { clearOrganizationWarehouseProvisioningCredentialsSteps } from './onboarding/warehouse-provisioning-job.queries';
import {
	orgHasMessagesSince,
	orgMessageWindowStart,
	selectLatestOrgActivityMessage,
} from './org-message-activity.queries';
import * as projectQueries from './project.queries';
import * as ssoProviderQueries from './sso-provider.queries';
import * as userQueries from './user.queries';

const WORKSPACE_WARNING_PERIOD_MS = 5 * 24 * 60 * 60 * 1000;

export const getOrganizationById = async (id: string): Promise<DBOrganization | null> => {
	const [org] = await db.select().from(s.organization).where(eq(s.organization.id, id)).execute();
	return org ?? null;
};

export const getOrganizationBySlug = async (slug: string): Promise<DBOrganization | null> => {
	const [org] = await db.select().from(s.organization).where(eq(s.organization.slug, slug)).execute();
	return org ?? null;
};

export const getWorkspaceCleanupNotice = async (noticeId: string, userId: string) => {
	const org = s.organization;
	const [result] = await db
		.select({
			orgId: org.id,
			organizationName: org.name,
			deadlineAt: org.cleanupDeadlineAt,
			cancelledAt: org.cleanupCancelledAt,
			paid: organizationHasLivePaidSubscription(org.id).mapWith(Boolean),
		})
		.from(org)
		.where(workspaceCleanupNoticeForAdmin(noticeId, userId))
		.execute();
	if (!result) {
		return null;
	}

	const { orgId, organizationName, deadlineAt, cancelledAt, paid } = result;
	const now = new Date();
	const [message] =
		cancelledAt || paid
			? []
			: await selectLatestOrgActivityMessage(orgId, workspaceActivityStart(now, deadlineAt), now);
	const status =
		cancelledAt || paid || message ? 'cancelled' : deadlineAt && deadlineAt <= now ? 'expired' : 'pending';
	return { organizationName, deadlineAt, status };
};

export const cancelWorkspaceCleanup = async (noticeId: string, userId: string): Promise<boolean> => {
	const now = new Date();
	const org = s.organization;
	const adminNotice = workspaceCleanupNoticeForAdmin(noticeId, userId);
	const [updated] = await db
		.update(org)
		.set({ cleanupCancelledAt: now, updatedAt: org.updatedAt })
		.where(
			and(
				adminNotice,
				isNull(org.cleanupCancelledAt),
				workspaceWarningOpen(now),
				workspaceCanReceiveWarning(now),
			),
		)
		.returning({ id: org.id })
		.execute();
	if (updated) {
		return true;
	}

	return (await getWorkspaceCleanupNotice(noticeId, userId))?.status === 'cancelled';
};

export function listOrganizationsForWorkspaceWarning(now: Date) {
	const org = s.organization;
	return db
		.select({ id: org.id, noticeId: org.cleanupNoticeId, cancelledAt: org.cleanupCancelledAt })
		.from(org)
		.where(
			and(
				isNull(org.deactivatedAt),
				workspaceCanReceiveWarning(now),
				or(
					workspaceNeedsNewNotice(now),
					and(
						isNotNull(org.cleanupNoticeId),
						isNotNull(org.cleanupNotifiedAdminIds),
						isNull(org.cleanupCancelledAt),
						workspaceWarningOpen(now),
					),
				),
			),
		);
}

export async function createWorkspaceCleanupNotice(orgId: string, now: Date): Promise<string | null> {
	const org = s.organization;
	const noticeId = crypto.randomUUID();
	const [created] = await db
		.update(org)
		.set({
			cleanupNoticeId: noticeId,
			cleanupDeadlineAt: null,
			cleanupCancelledAt: null,
			cleanupNotifiedAdminIds: [],
			updatedAt: org.updatedAt,
		})
		.where(
			and(
				eq(org.id, orgId),
				isNull(org.deactivatedAt),
				workspaceNeedsNewNotice(now),
				workspaceCanReceiveWarning(now),
			),
		)
		.returning({ id: org.id });
	return created ? noticeId : null;
}

export async function getWorkspaceWarningDelivery(noticeId: string, now: Date) {
	const org = s.organization;
	const [notice] = await db
		.select({
			orgId: org.id,
			organizationName: org.name,
			deadline: org.cleanupDeadlineAt,
			notifiedAdminIds: org.cleanupNotifiedAdminIds,
		})
		.from(org)
		.where(pendingWorkspaceWarning(noticeId, now));
	if (!notice?.notifiedAdminIds) {
		return null;
	}
	const admins = await selectOrganizationAdmins(notice.orgId);
	return { ...notice, notifiedAdminIds: notice.notifiedAdminIds, admins };
}

export async function recordWorkspaceWarningDelivery(
	noticeId: string,
	notifiedAdminIds: string[],
	adminId: string,
	now: Date,
) {
	const org = s.organization;
	const [notice] = await db
		.update(org)
		.set({
			cleanupDeadlineAt: sql`coalesce(${org.cleanupDeadlineAt}, ${sql.param(new Date(now.getTime() + WORKSPACE_WARNING_PERIOD_MS), org.cleanupDeadlineAt)})`,
			cleanupNotifiedAdminIds: [...notifiedAdminIds, adminId],
			updatedAt: org.updatedAt,
		})
		.where(and(pendingWorkspaceWarning(noticeId, now), eq(org.cleanupNotifiedAdminIds, notifiedAdminIds)))
		.returning({ deadline: org.cleanupDeadlineAt });
	return notice;
}

export async function cleanupExpiredWorkspaces(
	now = new Date(),
	hasStripeBillingProtection?: (stripeCustomerId: string) => Promise<boolean>,
): Promise<void> {
	const org = s.organization;
	const openNotice = and(isNotNull(org.cleanupNoticeId), isNull(org.cleanupCancelledAt), isNull(org.deactivatedAt));
	const paid = organizationHasLivePaidSubscription(org.id);
	const resetNotice = {
		cleanupNoticeId: null,
		cleanupDeadlineAt: null,
		cleanupNotifiedAdminIds: null,
	};
	await db
		.update(org)
		.set({
			cleanupCancelledAt: sql`case when ${paid} then ${sql.param(now, org.cleanupCancelledAt)}
				else (${selectLatestOrgActivityMessage(org.id, orgMessageWindowStart(now), now)}) end`,
			updatedAt: org.updatedAt,
		})
		.where(and(openNotice, or(paid, workspaceHasRecentMessages(now))));

	const expired = and(openNotice, lte(org.cleanupDeadlineAt, now), not(paid));
	const candidates = await db
		.select({
			id: org.id,
			noticeId: org.cleanupNoticeId,
			deadline: org.cleanupDeadlineAt,
			stripeCustomerId: s.organizationBilling.stripeCustomerId,
		})
		.from(org)
		.leftJoin(s.organizationBilling, eq(s.organizationBilling.orgId, org.id))
		.where(expired);
	const failures: Error[] = [];

	for (const { id, noticeId, deadline, stripeCustomerId } of candidates) {
		if (!noticeId || !deadline) {
			continue;
		}
		try {
			if (
				stripeCustomerId &&
				(!hasStripeBillingProtection || (await hasStripeBillingProtection(stripeCustomerId)))
			) {
				continue;
			}
			const since = workspaceActivityStart(now, deadline);
			const resumed = orgHasMessagesSince(org.id, since);
			await runStepsInTransaction(function* () {
				const notice = and(eq(org.id, id), eq(org.cleanupNoticeId, noticeId), expired);
				if (!(yield* lockWorkspaceForCleanup(notice))) {
					return;
				}

				yield* write((tx) =>
					tx
						.update(org)
						.set({
							cleanupCancelledAt: sql`(${selectLatestOrgActivityMessage(org.id, since)})`,
							updatedAt: org.updatedAt,
						})
						.where(and(notice, resumed)),
				);
				const [claimed] = yield* rows((tx) =>
					tx
						.update(org)
						.set({
							...resetNotice,
							deactivatedAt: now,
							googleClientId: null,
							googleClientSecret: null,
						})
						.where(and(notice, not(resumed)))
						.returning({ id: org.id }),
				);
				if (!claimed) {
					return;
				}

				yield* purgeWorkspaceCredentials(claimed.id, now);
			});
		} catch (error) {
			failures.push(new Error(`Workspace cleanup failed for organization ${id}`, { cause: error }));
		}
	}

	if (failures.length > 0) {
		throw new AggregateError(failures, `Workspace cleanup failed for ${failures.length} organization(s)`);
	}
}

/** Waits for in-flight message and billing writes before cleanup rechecks eligibility. */
function* lockWorkspaceForCleanup(notice: SQL | undefined): Steps<boolean> {
	if (!notice) {
		return false;
	}
	const org = s.organization;
	const [locked] = yield* rows((tx) => lockForNoKeyUpdate(tx.select({ id: org.id }).from(org).where(notice)));
	return Boolean(locked);
}

function* purgeWorkspaceCredentials(orgId: string, now: Date): Steps<void> {
	const project = s.project;
	const projectIds = (tx: DBExecutor) => tx.select({ id: project.id }).from(project).where(eq(project.orgId, orgId));
	for (const table of [
		s.sandboxSecret,
		s.projectWarehouseCredentials,
		s.mcpUserToken,
		s.mcpOAuthClient,
		s.mcpAppSession,
	]) {
		yield* write((tx) => tx.delete(table).where(inArray(table.projectId, projectIds(tx))));
	}

	yield* clearOrganizationWarehouseProvisioningCredentialsSteps(orgId, now);
	const llm = s.projectLlmConfig;
	yield* write((tx) =>
		tx
			.update(llm)
			.set({
				apiKey: '',
				credentials: null,
				disabledAt: sql`coalesce(${llm.disabledAt}, ${sql.param(now, llm.disabledAt)})`,
			})
			.where(and(inArray(llm.projectId, projectIds(tx)), eq(llm.credentialSource, 'database'))),
	);
	yield* write((tx) =>
		tx
			.update(s.projectDecisionConfig)
			.set({ apiKey: null, credentials: null })
			.where(inArray(s.projectDecisionConfig.projectId, projectIds(tx))),
	);
	yield* write((tx) =>
		tx
			.update(s.contextRecommendationConfig)
			.set({ encryptedGithubAccessToken: null })
			.where(inArray(s.contextRecommendationConfig.projectId, projectIds(tx))),
	);

	yield* write((tx) => tx.delete(s.apiKey).where(eq(s.apiKey.orgId, orgId)));
	const [sso] = yield* rows((tx) =>
		tx
			.delete(s.ssoProvider)
			.where(eq(s.ssoProvider.organizationId, orgId))
			.returning({ id: s.ssoProvider.providerId }),
	);
	if (sso) {
		yield* ssoProviderQueries.clearProviderAccountTokensSteps(sso.id);
	}

	yield* write((tx) =>
		tx
			.update(project)
			.set({
				envVars: {},
				slackSettings: null,
				teamsSettings: null,
				telegramSettings: null,
				mattermostSettings: null,
				discordSettings: null,
				whatsappSettings: null,
			})
			.where(eq(project.orgId, orgId)),
	);
}

function workspaceCleanupNoticeForAdmin(noticeId: string, userId: string) {
	const org = s.organization;
	return and(
		eq(org.cleanupNoticeId, noticeId),
		or(isNotNull(org.cleanupDeadlineAt), isNotNull(org.cleanupNotifiedAdminIds)),
		isNull(org.deactivatedAt),
		exists(
			db
				.select({ userId: s.orgMember.userId })
				.from(s.orgMember)
				.where(
					and(eq(s.orgMember.orgId, org.id), eq(s.orgMember.userId, userId), eq(s.orgMember.role, 'admin')),
				),
		),
	);
}

function workspaceNeedsNewNotice(now: Date) {
	const org = s.organization;
	const cutoff = orgMessageWindowStart(now);
	return and(
		lte(org.createdAt, cutoff),
		or(isNull(org.cleanupCancelledAt), lte(org.cleanupCancelledAt, cutoff)),
		or(isNull(org.cleanupNoticeId), isNotNull(org.cleanupCancelledAt)),
	);
}

function workspaceHasRecentMessages(now: Date) {
	return orgHasMessagesSince(s.organization.id, orgMessageWindowStart(now), now);
}

function workspaceCanReceiveWarning(now: Date) {
	return and(not(organizationHasLivePaidSubscription(s.organization.id)), not(workspaceHasRecentMessages(now)));
}

function workspaceActivityStart(now: Date, deadline: Date | null) {
	const recent = orgMessageWindowStart(now);
	return deadline ? new Date(Math.min(recent.getTime(), deadline.getTime() - WORKSPACE_WARNING_PERIOD_MS)) : recent;
}

function workspaceWarningOpen(now: Date) {
	const org = s.organization;
	return or(isNull(org.cleanupDeadlineAt), gt(org.cleanupDeadlineAt, now));
}

function pendingWorkspaceWarning(noticeId: string, now: Date) {
	const org = s.organization;
	return and(
		eq(org.cleanupNoticeId, noticeId),
		isNull(org.cleanupCancelledAt),
		isNull(org.deactivatedAt),
		workspaceWarningOpen(now),
		workspaceCanReceiveWarning(now),
	);
}

export const getEarliestOrganizationAdmin = async (
	orgId: string,
): Promise<{ id: string; email: string; name: string } | null> => {
	const [admin] = await selectOrganizationAdmins(orgId)
		.orderBy(asc(s.orgMember.createdAt), asc(s.orgMember.userId))
		.limit(1)
		.execute();
	if (!admin?.email.trim()) {
		return null;
	}
	return { ...admin, email: admin.email.trim() };
};

function selectOrganizationAdmins(orgId: string) {
	return db
		.select({ id: s.user.id, email: s.user.email, name: s.user.name })
		.from(s.orgMember)
		.innerJoin(s.user, eq(s.orgMember.userId, s.user.id))
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.orgMember.role, 'admin')));
}

export const getFirstOrganization = async (): Promise<DBOrganization | null> => {
	const [org] = await db.select().from(s.organization).limit(1).execute();
	return org ?? null;
};

export const createOrganization = async (org: NewOrganization): Promise<DBOrganization> => {
	const [created] = await db.insert(s.organization).values(org).returning().execute();
	return created;
};

export const getOrgMember = async (orgId: string, userId: string): Promise<DBOrgMember | null> => {
	const [member] = await db
		.select()
		.from(s.orgMember)
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.orgMember.userId, userId)))
		.execute();
	return member ?? null;
};

export const addOrgMember = async (member: NewOrgMember): Promise<DBOrgMember> => {
	const [created] = await db.insert(s.orgMember).values(member).returning().execute();
	return created;
};

export const addOrgMemberIfMissing = async (member: NewOrgMember): Promise<void> => {
	await db.insert(s.orgMember).values(member).onConflictDoNothing().execute();
};

type UserOrgMembership = DBOrgMember & { organization: DBOrganization };

export const getUserOrgMembership = async (
	userId: string,
	selectedOrganizationId?: string | null,
): Promise<UserOrgMembership | null> => {
	if (selectedOrganizationId) {
		return findUserOrgMembership(userId, selectedOrganizationId);
	}

	return findUserOrgMembership(userId);
};

export const listUserOrgMemberships = async (userId: string) => {
	return db
		.select({
			id: s.organization.id,
			name: s.organization.name,
			role: s.orgMember.role,
		})
		.from(s.orgMember)
		.innerJoin(s.organization, eq(s.orgMember.orgId, s.organization.id))
		.where(and(eq(s.orgMember.userId, userId), isNull(s.organization.deactivatedAt)))
		.orderBy(asc(s.organization.name), asc(s.organization.id))
		.execute();
};

const findUserOrgMembership = async (userId: string, organizationId?: string): Promise<UserOrgMembership | null> => {
	const [result] = await db
		.select({
			orgId: s.orgMember.orgId,
			userId: s.orgMember.userId,
			role: s.orgMember.role,
			createdAt: s.orgMember.createdAt,
			organization: s.organization,
		})
		.from(s.orgMember)
		.innerJoin(s.organization, eq(s.orgMember.orgId, s.organization.id))
		.where(
			and(
				eq(s.orgMember.userId, userId),
				organizationId ? eq(s.orgMember.orgId, organizationId) : undefined,
				isNull(s.organization.deactivatedAt),
			),
		)
		.orderBy(asc(s.orgMember.createdAt))
		.limit(1)
		.execute();
	return result ?? null;
};

export const getUserOrgMembershipByProject = async (
	userId: string,
	projectId: string,
): Promise<UserOrgMembership | null> => {
	const [result] = await db
		.select({
			orgId: s.orgMember.orgId,
			userId: s.orgMember.userId,
			role: s.orgMember.role,
			createdAt: s.orgMember.createdAt,
			organization: s.organization,
		})
		.from(s.orgMember)
		.innerJoin(s.organization, eq(s.orgMember.orgId, s.organization.id))
		.innerJoin(s.project, eq(s.project.orgId, s.organization.id))
		.where(and(eq(s.orgMember.userId, userId), eq(s.project.id, projectId), isNull(s.organization.deactivatedAt)))
		.limit(1)
		.execute();
	return result ?? null;
};

export const getUserRoleInOrg = async (orgId: string, userId: string): Promise<OrgRole | null> => {
	const member = await getOrgMember(orgId, userId);
	return member?.role ?? null;
};

export const updateGoogleSettings = async (
	orgId: string,
	settings: {
		googleClientId: string | null;
		googleClientSecret: string | null;
		googleAuthDomains: string | null;
	},
): Promise<DBOrganization> => {
	const [updated] = await db
		.update(s.organization)
		.set(settings)
		.where(eq(s.organization.id, orgId))
		.returning()
		.execute();
	return updated;
};

export const getGoogleConfig = async () => {
	const org = await getFirstOrganization();
	return buildGoogleConfig(org, true);
};

export const getGoogleConfigForOrganization = async (orgId: string, includeEnvFallback = false) => {
	const org = await getOrganizationById(orgId);
	return buildGoogleConfig(org, includeEnvFallback);
};

/**
 * Cloud mode: find the organization that claims a user's email domain.
 * Domains are stored per-organization as a comma-separated list in `googleAuthDomains`.
 * The first organization whose list contains the domain wins.
 */
export const findOrganizationByEmailDomain = async (email: string): Promise<DBOrganization | null> => {
	const domain = email.split('@').at(1)?.trim().toLowerCase();
	if (!domain) {
		return null;
	}

	const orgs = await db
		.select()
		.from(s.organization)
		.where(isNotNull(s.organization.googleAuthDomains))
		.orderBy(asc(s.organization.createdAt))
		.execute();

	return orgs.find((org) => parseEmailDomains(org.googleAuthDomains).includes(domain)) ?? null;
};

export const updateOrganizationName = async (orgId: string, name: string): Promise<void> => {
	await db.update(s.organization).set({ name }).where(eq(s.organization.id, orgId)).execute();
};

export const updateOrganizationBypassBilling = async (orgId: string, bypassBilling: boolean): Promise<void> => {
	await db.update(s.organization).set({ bypassBilling }).where(eq(s.organization.id, orgId)).execute();
};

export const updateOrganizationDeactivatedAt = async (orgId: string, deactivatedAt: Date | null): Promise<void> => {
	await db.update(s.organization).set({ deactivatedAt }).where(eq(s.organization.id, orgId)).execute();
};

/** An organization deactivated from the cloud backoffice. */
export const isOrganizationDeactivated = async (orgId: string): Promise<boolean> => {
	if (env.NAO_MODE !== 'cloud') {
		return false;
	}
	const organization = await getOrganizationById(orgId);
	return Boolean(organization?.deactivatedAt);
};

export const deleteOrganization = async (orgId: string): Promise<void> => {
	await db.delete(s.organization).where(eq(s.organization.id, orgId)).execute();
};

export const updateOrganizationLicense = async (orgId: string, license: string | null): Promise<void> => {
	await db.update(s.organization).set({ license }).where(eq(s.organization.id, orgId)).execute();
};

export const updateOrganizationEmailDomains = async (orgId: string, domains: string | null): Promise<void> => {
	await db.update(s.organization).set({ googleAuthDomains: domains }).where(eq(s.organization.id, orgId)).execute();
};

/**
 * Cloud mode: the set of email domains the organization can prove it owns,
 * derived from its members that have a verified email address.
 */
export const getVerifiedMemberEmailDomains = async (orgId: string): Promise<Set<string>> => {
	const rows = await db
		.select({ email: s.user.email })
		.from(s.orgMember)
		.innerJoin(s.user, eq(s.orgMember.userId, s.user.id))
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.user.emailVerified, true)))
		.execute();

	const domains = new Set<string>();
	for (const { email } of rows) {
		const domain = email.split('@').at(1)?.trim().toLowerCase();
		if (domain) {
			domains.add(domain);
		}
	}
	return domains;
};

/**
 * Cloud mode: whether another organization has already claimed the given email domain, for Google or SSO sign-in.
 * An SSO claim also covers subdomains, so it conflicts with Google claims on them.
 */
export const isEmailDomainClaimedByAnotherOrg = async (
	domain: string,
	orgId: string,
	{ includeSubdomains = false }: { includeSubdomains?: boolean } = {},
): Promise<boolean> => {
	const normalized = domain.trim().toLowerCase();
	const [orgs, ssoProviders] = await Promise.all([
		db.select().from(s.organization).where(isNotNull(s.organization.googleAuthDomains)).execute(),
		ssoProviderQueries.listSsoProviderSummaries(),
	]);
	const claimedForGoogle = orgs.some(
		(org) =>
			org.id !== orgId &&
			parseEmailDomains(org.googleAuthDomains).some((claimed) =>
				includeSubdomains ? isDomainCoveredBy(claimed, [normalized]) : claimed === normalized,
			),
	);
	const claimedForSso = ssoProviders.some(
		(provider) =>
			provider.organizationId !== orgId && areDomainsOverlapping(normalized, parseEmailDomains(provider.domain)),
	);
	return claimedForGoogle || claimedForSso;
};

function areDomainsOverlapping(domain: string, claimedDomains: string[]): boolean {
	return (
		isDomainCoveredBy(domain, claimedDomains) ||
		claimedDomains.some((claimed) => isDomainCoveredBy(claimed, [domain]))
	);
}

function parseEmailDomains(domains: string | null): string[] {
	if (!domains) {
		return [];
	}
	return domains
		.split(',')
		.map((domain) => domain.trim().toLowerCase())
		.filter(Boolean);
}

function buildGoogleConfig(org: DBOrganization | null, includeEnvFallback: boolean) {
	const envClientId = includeEnvFallback ? env.GOOGLE_CLIENT_ID : undefined;
	const envClientSecret = includeEnvFallback ? env.GOOGLE_CLIENT_SECRET : undefined;
	const envAuthDomains = includeEnvFallback ? env.GOOGLE_AUTH_DOMAINS : undefined;

	return {
		orgId: org?.id,
		clientId: org?.googleClientId || envClientId || '',
		clientSecret: org?.googleClientSecret || envClientSecret || '',
		authDomains: org?.googleAuthDomains || envAuthDomains || '',
		usingDbOverride: !!(org?.googleClientId && org?.googleClientSecret),
	};
}

export const getOrCreateDefaultOrganization = async (): Promise<DBOrganization> => {
	const existing = await getFirstOrganization();
	if (existing) {
		return existing;
	}

	return createOrganization({
		name: 'Default Organization',
		slug: 'default',
	});
};

/**
 * Initialize default organization and project for the first user.
 * Creates the organization, adds the user as admin, and creates the default project.
 * All operations are wrapped in a transaction.
 */
export const initializeDefaultOrganizationForFirstUser = async (userId: string): Promise<void> => {
	const userCount = await userQueries.countUsers();
	if (userCount !== 1) {
		return;
	}

	const existingOrg = await getFirstOrganization();
	if (existingOrg) {
		return;
	}

	const projectPaths = await getActiveProjectPaths();

	await runStepsInTransaction(function* () {
		const [org] = yield* rows((executor) =>
			executor.insert(s.organization).values({ name: 'Default Organization', slug: 'default' }).returning(),
		);

		yield* write((executor) => executor.insert(s.orgMember).values({ orgId: org.id, userId, role: 'admin' }));

		for (const projectPath of projectPaths) {
			const [existingProject] = yield* rows((executor) =>
				executor.select().from(s.project).where(eq(s.project.path, projectPath)),
			);

			if (!existingProject) {
				const project = yield* projectQueries.createProjectSteps({
					name: getProjectNameFromPath(projectPath),
					type: 'local',
					path: projectPath,
					orgId: org.id,
				});

				yield* write((executor) =>
					executor.insert(s.projectMember).values({ projectId: project.id, userId, role: 'admin' }),
				);
			}
		}
	});
};

export const addUserToDefaultOrganizationIfExists = async (userId: string): Promise<void> => {
	const existingMembership = await getUserOrgMembership(userId);
	if (existingMembership) {
		return;
	}

	const org = await getFirstOrganization();
	if (!org) {
		return;
	}

	await addOrgMemberIfMissing({
		orgId: org.id,
		userId,
		role: env.DEFAULT_USER_ROLE,
	});
};

/**
 * Add a user to the default organization and project if they don't already exist.
 * Called when a new user signs up.
 * Idempotent: safe to call multiple times for the same user.
 */
export const addUserToDefaultProjectIfExists = async (userId: string): Promise<void> => {
	const org = await getFirstOrganization();
	if (!org) {
		return;
	}

	const project = await projectQueries.getDefaultProject();
	if (!project) {
		return;
	}

	const role = env.DEFAULT_USER_ROLE;

	await runStepsInTransaction(function* () {
		const [existingOrgMember] = yield* rows((executor) =>
			executor
				.select({ userId: s.orgMember.userId })
				.from(s.orgMember)
				.where(and(eq(s.orgMember.orgId, org.id), eq(s.orgMember.userId, userId)))
				.limit(1),
		);
		if (!existingOrgMember) {
			yield* write((executor) => executor.insert(s.orgMember).values({ orgId: org.id, userId, role }));
		}

		const [existingProjectMember] = yield* rows((executor) =>
			executor
				.select({ userId: s.projectMember.userId })
				.from(s.projectMember)
				.where(and(eq(s.projectMember.projectId, project.id), eq(s.projectMember.userId, userId)))
				.limit(1),
		);
		if (!existingProjectMember) {
			yield* write((executor) =>
				executor.insert(s.projectMember).values({ projectId: project.id, userId, role }),
			);
		}
	});
};

/**
 * Cloud mode: create a personal default organization for a new user.
 * Skips if the user is already a member of any organization (e.g. invited before signup).
 */
export const initializePersonalOrganization = async (userId: string): Promise<void> => {
	const existingMembership = await getUserOrgMembership(userId);
	if (existingMembership) {
		return;
	}

	const user = await userQueries.getUser({ id: userId });
	const orgName = user ? `${user.name}'s Organization` : 'Personal Organization';
	const orgSlug = `org-${userId.replace(/-/g, '').slice(0, 16)}`;

	await runStepsInTransaction(function* () {
		const [org] = yield* rows((executor) =>
			executor.insert(s.organization).values({ name: orgName, slug: orgSlug }).returning(),
		);

		yield* write((executor) => executor.insert(s.orgMember).values({ orgId: org.id, userId, role: 'admin' }));
	});
};

/**
 * Startup check: Ensures organization structure is valid.
 * - If there are users but no organization, creates one and assigns first user as org_admin
 * - If there are projects without an org, assigns them to the default org
 * - Ensures a project exists for each configured project path (NAO_DEFAULT_PROJECT_PATH, NAO_PROJECT_PATHS)
 */
export const ensureOrganizationSetup = async (): Promise<void> => {
	const firstUser = await userQueries.getFirstUser();
	if (!firstUser) {
		return; // No users yet, nothing to do
	}

	// Check if there's an organization
	let org = await getFirstOrganization();

	if (!org) {
		// Create default organization
		org = await createOrganization({
			name: 'Default Organization',
			slug: 'default',
		});

		// Add first user as org_admin
		await addOrgMember({
			orgId: org.id,
			userId: firstUser.id,
			role: 'admin',
		});
	}

	// Check if first user is a member of the org
	const membership = await getOrgMember(org.id, firstUser.id);
	if (!membership) {
		await addOrgMember({
			orgId: org.id,
			userId: firstUser.id,
			role: 'admin',
		});
	}

	// Assign any orphaned projects (projects without org) to the default org
	await db.update(s.project).set({ orgId: org.id }).where(isNull(s.project.orgId)).execute();

	await ensureConfiguredProjects(org);
};
export interface OrgMemberWithUser {
	id: string;
	name: string;
	email: string;
	role: OrgRole;
	status: MemberStatus;
	twoFactorEnabled: boolean;
	hasPassword: boolean;
}

export interface OrgProjectWithAccess {
	id: string;
	name: string;
	path: string | null;
	role: UserRole;
	createdAt: Date;
	updatedAt: Date;
}

/**
 * Everyone who can reach the organization: its members plus project-only members, who are added
 * from a project's Users & Groups page or auto-provisioned by Slack. Both kinds consume a licensed seat.
 */
export const countOrgUsers = async (orgId: string): Promise<number> => {
	const people = db.$with('org_people').as(
		db
			.select({ userId: s.orgMember.userId })
			.from(s.orgMember)
			.where(eq(s.orgMember.orgId, orgId))
			.unionAll(
				db
					.select({ userId: s.projectMember.userId })
					.from(s.projectMember)
					.innerJoin(s.project, eq(s.projectMember.projectId, s.project.id))
					.where(eq(s.project.orgId, orgId)),
			),
	);

	const rows = await db
		.with(people)
		.select({ total: sql<number>`count(distinct ${people.userId})` })
		.from(people);

	return Number(rows[0]?.total ?? 0);
};

export const listOrgMembersWithUsers = async (orgId: string): Promise<OrgMemberWithUser[]> => {
	const rows = await db
		.select({
			id: s.orgMember.userId,
			name: s.user.name,
			email: s.user.email,
			role: s.orgMember.role,
			status: userQueries.userMemberStatus,
			twoFactorEnabled: s.user.twoFactorEnabled,
			hasPassword: userQueries.userHasPassword,
		})
		.from(s.orgMember)
		.innerJoin(s.user, eq(s.orgMember.userId, s.user.id))
		.where(eq(s.orgMember.orgId, orgId))
		.execute();
	return rows;
};

export const listOrgProjectsWithAccess = async (orgId: string, userId: string): Promise<OrgProjectWithAccess[]> => {
	const rows = await db
		.select({
			id: s.project.id,
			name: s.project.name,
			path: s.project.path,
			role: sql<UserRole>`coalesce(${s.projectMember.role}, ${s.orgMember.role}, 'viewer')`,
			createdAt: s.project.createdAt,
			updatedAt: s.project.updatedAt,
		})
		.from(s.project)
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)))
		.where(and(eq(s.project.orgId, orgId), isNull(s.project.deactivatedAt)))
		.orderBy(asc(s.project.name))
		.execute();

	return rows;
};

export const listOrgProjectsForContextCleanup = async (
	orgId: string,
	userId: string,
): Promise<Array<{ id: string; path: string | null; role: UserRole | null }>> => {
	return db
		.select({
			id: s.project.id,
			path: s.project.path,
			role: sql<UserRole | null>`coalesce(${s.projectMember.role}, ${s.orgMember.role})`,
		})
		.from(s.project)
		.leftJoin(s.projectMember, and(eq(s.projectMember.projectId, s.project.id), eq(s.projectMember.userId, userId)))
		.leftJoin(s.orgMember, and(eq(s.orgMember.orgId, s.project.orgId), eq(s.orgMember.userId, userId)))
		.where(eq(s.project.orgId, orgId))
		.execute();
};

export const updateOrgMemberRole = async (orgId: string, userId: string, role: OrgRole): Promise<void> => {
	await db
		.update(s.orgMember)
		.set({ role })
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.orgMember.userId, userId)))
		.execute();
};

export const removeOrgMember = async (orgId: string, userId: string): Promise<void> => {
	await db
		.delete(s.orgMember)
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.orgMember.userId, userId)))
		.execute();
};

export const removeOrgMemberFromProjects = async (orgId: string, userId: string): Promise<void> => {
	const projects = await db.select({ id: s.project.id }).from(s.project).where(eq(s.project.orgId, orgId)).execute();

	for (const project of projects) {
		await projectQueries.removeProjectMember(project.id, userId);
	}
};

export const countOrgAdmins = async (orgId: string): Promise<number> => {
	const [result] = await db
		.select({ count: count() })
		.from(s.orgMember)
		.where(and(eq(s.orgMember.orgId, orgId), eq(s.orgMember.role, 'admin')))
		.execute();
	return result?.count ?? 0;
};

/**
 * Ensures a project exists for each configured project path.
 * When users change the project paths and restart, the DB may not have a record for the new paths.
 */
const ensureConfiguredProjects = async (org: DBOrganization): Promise<void> => {
	const projectPaths = await getActiveProjectPaths();
	warnIfMultiProjectUnlicensed(projectPaths);

	for (const projectPath of projectPaths) {
		const existing = await projectQueries.getProjectByPath(projectPath);
		if (existing) {
			continue;
		}

		await projectQueries.createProject({
			name: getProjectNameFromPath(projectPath),
			type: 'local',
			path: projectPath,
			orgId: org.id,
		});
	}
};

const warnIfMultiProjectUnlicensed = (activeProjectPaths: string[]): void => {
	const configuredProjectPaths = getConfiguredProjectPaths();
	if (activeProjectPaths.length >= configuredProjectPaths.length) {
		return;
	}
	console.warn(
		`[projects] ${configuredProjectPaths.length} project paths are configured but running several projects requires an Enterprise license with the multi-project feature. Only ${activeProjectPaths[0]} is loaded.`,
	);
};
