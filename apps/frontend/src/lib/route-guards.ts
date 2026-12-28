import { redirect } from '@tanstack/react-router';

import { queryClient, trpc } from '@/main';

/** Open to every user, whether or not their groups grant the advanced settings. */
const PERSONAL_SETTINGS_PAGES = ['/settings/account', '/settings/connectors', '/settings/notifications'];

export async function requireAdvancedSettingsAccess(pathname: string) {
	if (PERSONAL_SETTINGS_PAGES.some((page) => pathname.startsWith(page))) {
		return;
	}
	const [project, access] = await Promise.all([
		queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions()),
		queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()).catch(() => null),
	]);
	if (!project) {
		return;
	}
	const resolvedAccess = access ?? (await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()));
	if (!resolvedAccess.canSeeAdvancedSettings) {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireAdmin() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || project.userRole !== 'admin') {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireNonCloud() {
	const config = await queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions());
	if (config.naoMode === 'cloud') {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireOrganizationAdminCloudBilling() {
	const [config, organization] = await Promise.all([
		queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions()),
		queryClient.ensureQueryData(trpc.organization.get.queryOptions()).catch(() => null),
	]);
	if (config.naoMode !== 'cloud' || !config.cloudBillingEnabled) {
		throw redirect({ to: '/settings/account' });
	}
	const resolvedOrganization =
		organization ?? (await queryClient.ensureQueryData(trpc.organization.get.queryOptions()));
	if (resolvedOrganization.role !== 'admin') {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireCloud() {
	const config = await queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions());
	if (config.naoMode !== 'cloud') {
		throw redirect({ to: '/settings/account' });
	}
	return config;
}

export async function requireAdminNonCloud() {
	await Promise.all([requireAdmin(), requireNonCloud()]);
}

export async function requireNonViewerNonCloud() {
	await Promise.all([requireNonViewer(), requireNonCloud()]);
}

export async function requireContextAdminOrAdmin() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || (project.userRole !== 'admin' && project.userRole !== 'context_admin')) {
		throw redirect({ to: '/settings/account' });
	}
}

/** The Context Hub opens to context editors, and to members whose groups grant personal skills, on those alone. */
export async function requireContextHubOrPersonalSkillsAccess() {
	const [project, access, { canRoleManagePersonalSkills }] = await Promise.all([
		queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions()),
		queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()),
		import('@nao/shared'),
	]);
	if (!project || !canRoleManagePersonalSkills(project.userRole, access.features.personalSkills)) {
		throw redirect({ to: '/settings/account' });
	}
}

/** The SQL editor opens to the non-viewers whose groups grant it. */
export async function requireSqlEditorAccess() {
	const [project, access] = await Promise.all([
		queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions()),
		queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()).catch(() => null),
	]);
	if (!project || project.userRole === 'viewer') {
		throw redirect({ to: '/' });
	}
	const resolvedAccess = access ?? (await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()));
	if (!resolvedAccess.features.sqlEditor) {
		throw redirect({ to: '/' });
	}
}

/** Loads whether the file tree is granted before the Context Hub renders, so it opens in the right view. */
export async function requireContextHubAccess() {
	const [, access] = await Promise.all([
		requireContextAdminOrAdmin(),
		queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions()).catch(() => null),
	]);
	if (!access) {
		await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions());
	}
}

export async function requireNonViewer() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || project.userRole === 'viewer') {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireAutomationsEnabled() {
	const config = await queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions());
	if (!config.automationsEnabled) {
		throw redirect({ to: '/' });
	}
}

export async function requireOrganizationAdmin() {
	const organization = await queryClient.ensureQueryData(trpc.organization.get.queryOptions());
	if (organization.role !== 'admin') {
		throw redirect({ to: '/settings/account' });
	}
}
