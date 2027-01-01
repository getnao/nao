/* @license Enterprise */

import type { UserRole } from '@nao/shared/types';

import * as backofficeQueries from '../queries/backoffice.queries';
import * as statsQueries from '../queries/backoffice-stats.queries';
import * as userQueries from '../queries/backoffice-user.queries';
import * as billingQueries from '../queries/billing.queries';
import * as orgQueries from '../queries/organization.queries';
import * as projectQueries from '../queries/project.queries';
import type { SearchPaginationInput } from '../types/backoffice';
import type { OrgRole } from '../types/organization';
import { HandlerError } from '../utils/error';
import { extractConfiguredDatabases } from '../utils/nao-config';
import { loadBillingSummaryContext, toBillingSummary } from './backoffice-billing.service';
import { deleteOrganizationPermanently, deleteProjectPermanently } from './backoffice-deletion.service';
import { reconcileGroupsMembershipsForUser } from './groups-config-apply.service';
import { isLicenseExpired, verifyOrganizationLicense } from './license.service';
import * as membershipService from './membership.service';
import { assessProjectReadiness } from './project-readiness.service';

export async function listOrganizations(input: SearchPaginationInput) {
	const page = await backofficeQueries.listOrganizations(input);
	const summaryContext = await loadBillingSummaryContext(page.items.map(({ id }) => id));
	return {
		...page,
		items: await Promise.all(
			page.items.map(async ({ billing, license, ...organization }) => ({
				...organization,
				license: await toOrganizationLicenseSummary(organization.id, license),
				billing: toBillingSummary({ ...organization, billing }, summaryContext),
			})),
		),
	};
}

export async function getOrganizationDetail(orgId: string) {
	const organization = await requireOrganization(orgId);
	const [members, projects, apiKeys, stats] = await Promise.all([
		backofficeQueries.getOrganizationMembers(orgId),
		backofficeQueries.getOrganizationProjects(orgId),
		backofficeQueries.getOrganizationApiKeys(orgId),
		statsQueries.getOrganizationStats(orgId),
	]);
	return { organization: await toOrganizationSummary(organization), members, projects, apiKeys, stats };
}

export async function updateOrganization(
	orgId: string,
	{
		deactivated,
		...values
	}: { name?: string; bypassBilling?: boolean; license?: string | null; deactivated?: boolean },
) {
	const organization = await requireOrganization(orgId);
	if (values.license) {
		await assertActiveOrganizationLicense(orgId, values.license);
	}
	if (values.name !== undefined) {
		await orgQueries.updateOrganizationName(orgId, values.name);
	}
	if (values.bypassBilling !== undefined) {
		await orgQueries.updateOrganizationBypassBilling(orgId, values.bypassBilling);
	}
	if (values.license !== undefined) {
		await orgQueries.updateOrganizationLicense(orgId, values.license);
	}
	const { deactivatedAt } = resolveDeactivationChange(organization.deactivatedAt, deactivated);
	if (deactivatedAt !== undefined) {
		await orgQueries.updateOrganizationDeactivatedAt(orgId, deactivatedAt);
	}
	return toOrganizationSummary(await requireOrganization(orgId));
}

export async function deleteOrganization(orgId: string): Promise<void> {
	await deleteOrganizationPermanently(orgId);
}

export async function putOrganizationMember(orgId: string, userId: string, role: OrgRole) {
	return membershipService.putOrganizationMember(orgId, userId, role);
}

export async function removeOrganizationMember(orgId: string, userId: string): Promise<void> {
	return membershipService.removeOrganizationMember(orgId, userId);
}

export async function getProjectDetail(projectId: string) {
	const project = await requireProject(projectId);
	const [{ llmProviders, budgets }, members, stats] = await Promise.all([
		backofficeQueries.getProjectSecretMetadata(projectId),
		backofficeQueries.getProjectMembers(projectId),
		statsQueries.getProjectStats(projectId),
	]);
	const inspection = inspectProject(project);
	return {
		project: toProjectSummary(project),
		members,
		context: inspection.context,
		databases: inspection.databases,
		secrets: {
			envVarNames: inspection.context.setEnvVarNames,
			llmProviders: llmProviders.map((provider) => ({
				provider: provider.provider,
				hasApiKey: isSet(provider.apiKey),
				hasCredentials: isSet(provider.credentials),
				hasBaseUrl: isSet(provider.baseUrl),
				enabledModelCount: provider.enabledModels.length,
			})),
			messaging: {
				slack: project.slackSettings !== null,
				teams: project.teamsSettings !== null,
				telegram: project.telegramSettings !== null,
				mattermost: project.mattermostSettings !== null,
				whatsapp: project.whatsappSettings !== null,
			},
			mcpEndpointEnabled: project.mcpEndpointSettings?.enabled ?? false,
		},
		budgets: budgets.map((budget) => ({
			...budget,
			period: formatBudgetPeriod(budget.period),
		})),
		stats,
	};
}

export async function updateProject(projectId: string, { deactivated }: { deactivated: boolean }) {
	const project = await requireProject(projectId);
	const { deactivatedAt } = resolveDeactivationChange(project.deactivatedAt, deactivated);
	if (deactivatedAt !== undefined) {
		await projectQueries.updateProjectDeactivatedAt(projectId, deactivatedAt);
	}
	return toProjectSummary(await requireProject(projectId));
}

export async function deleteProject(projectId: string): Promise<void> {
	await deleteProjectPermanently(projectId);
}

export async function putProjectMember(projectId: string, userId: string, role: UserRole) {
	return membershipService.putProjectMember(projectId, userId, role);
}

export async function removeProjectMember(projectId: string, userId: string): Promise<void> {
	return membershipService.removeProjectMember(projectId, userId);
}

export async function getUserDetail(userId: string) {
	const user = await requireUser(userId);
	const [organizations, projects, usage] = await Promise.all([
		userQueries.getUserOrganizations(userId),
		userQueries.getUserProjects(userId),
		userQueries.getUserStats(userId),
	]);
	return { user: toUserSummary(user), organizations, projects, ...usage };
}

export async function updateUser(
	userId: string,
	{ deactivated, ...values }: { name?: string; email?: string; deactivated?: boolean },
) {
	const user = await requireUser(userId);
	if (values.email !== undefined) {
		const owner = await userQueries.getUserByEmail(values.email);
		if (owner && owner.id !== userId) {
			throw new HandlerError('CONFLICT', 'Email is already in use');
		}
	}
	const changes = { ...values, ...resolveUserDeactivationChange(user, deactivated) };
	const updated = Object.keys(changes).length ? await userQueries.updateUserForBackoffice(userId, changes) : user;
	if (values.email !== undefined && values.email !== user.email) {
		await reconcileGroupsMembershipsForUser(userId);
	}
	if (deactivated) {
		await userQueries.revokeUserCredentials(userId);
	}
	return toUserSummary(updated!);
}

async function requireOrganization(orgId: string) {
	const organization = await billingQueries.getOrganizationWithBilling(orgId);
	if (!organization) {
		throw new HandlerError('NOT_FOUND', 'Organization not found');
	}
	return organization;
}

async function requireProject(projectId: string) {
	const project = await backofficeQueries.getProjectForBackoffice(projectId);
	if (!project) {
		throw new HandlerError('NOT_FOUND', 'Project not found');
	}
	return project;
}

async function requireUser(userId: string) {
	const user = await userQueries.getUserForBackoffice(userId);
	if (!user) {
		throw new HandlerError('NOT_FOUND', 'User not found');
	}
	return user;
}

function inspectProject(project: Awaited<ReturnType<typeof requireProject>>) {
	const readiness = assessProjectReadiness(project);
	const configuredDatabases = readiness.directoryExists ? extractConfiguredDatabases(project.path!) : [];
	return {
		context: {
			hasPath: readiness.hasPath,
			directoryExists: readiness.directoryExists,
			naoConfigExists: readiness.naoConfigExists,
			requiredEnvVars: readiness.requiredEnvVars,
			setEnvVarNames: readiness.setEnvVarNames,
			missingEnvVars: readiness.missingEnvVars,
		},
		databases: configuredDatabases.map((database) => ({
			id: database.id,
			type: database.type ?? '',
			requiredEnvVars: readiness.requiredEnvVars,
			missingEnvVars: readiness.missingEnvVars,
			configured: readiness.missingEnvVars.length === 0,
		})),
	};
}

async function assertActiveOrganizationLicense(orgId: string, token: string): Promise<void> {
	const license = await verifyOrganizationLicense(orgId, token);
	if (!license) {
		throw new HandlerError('BAD_REQUEST', 'This license is invalid or was issued for another organization.');
	}
	if (isLicenseExpired(license)) {
		throw new HandlerError('BAD_REQUEST', 'This license has expired.');
	}
}

/** Describes the stored license without ever returning the token, which would let anyone replay it. */
async function toOrganizationLicenseSummary(orgId: string, token: string | null) {
	if (!token) {
		return null;
	}
	const license = await verifyOrganizationLicense(orgId, token);
	if (!license) {
		return { status: 'invalid' as const };
	}
	return {
		status: isLicenseExpired(license) ? ('expired' as const) : ('active' as const),
		companyName: license.companyName,
		subscriptionId: license.subscriptionId,
		expiresAt: license.expiresAt,
		features: license.features,
	};
}

async function toOrganizationSummary(organization: Awaited<ReturnType<typeof requireOrganization>>) {
	return {
		id: organization.id,
		name: organization.name,
		slug: organization.slug,
		googleAuthDomains: (organization.googleAuthDomains ?? '')
			.split(',')
			.map((domain) => domain.trim())
			.filter(Boolean),
		hasGoogleSso: isSet(organization.googleClientId) && isSet(organization.googleClientSecret),
		bypassBilling: organization.bypassBilling,
		deactivatedAt: organization.deactivatedAt,
		license: await toOrganizationLicenseSummary(organization.id, organization.license),
		billing: toBillingSummary(organization, await loadBillingSummaryContext([organization.id])),
		createdAt: organization.createdAt,
		updatedAt: organization.updatedAt,
	};
}

function toProjectSummary(project: Awaited<ReturnType<typeof requireProject>>) {
	return {
		id: project.id,
		orgId: project.orgId ?? '',
		orgName: project.orgName ?? '',
		name: project.name,
		type: project.type,
		hasPath: isSet(project.path),
		deactivatedAt: project.deactivatedAt,
		createdAt: project.createdAt,
		updatedAt: project.updatedAt,
	};
}

function toUserSummary(user: NonNullable<Awaited<ReturnType<typeof userQueries.getUserForBackoffice>>>) {
	return {
		id: user.id,
		name: user.name,
		email: user.email,
		emailVerified: user.emailVerified,
		image: user.image,
		requiresPasswordReset: user.requiresPasswordReset,
		memoryEnabled: user.memoryEnabled,
		hasGithubToken: isSet(user.githubAccessToken),
		hasGitlabToken: isSet(user.gitlabAccessToken),
		deactivatedAt: user.deactivatedAt,
		createdAt: user.createdAt,
		updatedAt: user.updatedAt,
	};
}

/** Dates a held signup's deactivation after its creation, so approving the signup no longer reactivates it. */
function resolveUserDeactivationChange(
	user: { createdAt: Date; deactivatedAt: Date | null },
	deactivated: boolean | undefined,
): { deactivatedAt?: Date | null } {
	if (deactivated && user.deactivatedAt?.getTime() === user.createdAt.getTime()) {
		return { deactivatedAt: new Date() };
	}
	return resolveDeactivationChange(user.deactivatedAt, deactivated);
}

/** Keeps the original deactivation date when an already deactivated user, organization or project is deactivated again. */
function resolveDeactivationChange(
	currentDeactivatedAt: Date | null,
	deactivated: boolean | undefined,
): { deactivatedAt?: Date | null } {
	if (deactivated === undefined || deactivated === (currentDeactivatedAt !== null)) {
		return {};
	}
	return { deactivatedAt: deactivated ? new Date() : null };
}

function formatBudgetPeriod(period: 'day' | 'week' | 'month'): 'daily' | 'weekly' | 'monthly' {
	if (period === 'day') {
		return 'daily';
	}
	if (period === 'week') {
		return 'weekly';
	}
	return 'monthly';
}

function isSet(value: unknown): boolean {
	if (typeof value === 'string') {
		return value.trim().length > 0;
	}
	if (value && typeof value === 'object') {
		return Object.keys(value).length > 0;
	}
	return value !== null && value !== undefined;
}
