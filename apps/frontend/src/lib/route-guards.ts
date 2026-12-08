import { redirect } from '@tanstack/react-router';

import { canRoleManagePersonalSkills } from '@nao/shared';

import { queryClient, trpc } from '@/main';

export async function requireAdvancedSettingsAccess(pathname: string) {
	if (pathname.startsWith('/settings/account')) {
		return;
	}
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project) {
		return;
	}
	const access = await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions());
	if (!access.canSeeAdvancedSettings) {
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
	const config = await requireCloud();
	if (!config.cloudBillingEnabled) {
		throw redirect({ to: '/settings/account' });
	}
	await requireOrganizationAdmin();
}

export async function requireCloud() {
	const config = await queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions());
	if (config.naoMode !== 'cloud') {
		throw redirect({ to: '/settings/account' });
	}
	return config;
}

export async function requireAdminNonCloud() {
	await requireAdmin();
	await requireNonCloud();
}

export async function requireNonViewerNonCloud() {
	await requireNonViewer();
	await requireNonCloud();
}

export async function requireContextAdminOrAdmin() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || (project.userRole !== 'admin' && project.userRole !== 'context_admin')) {
		throw redirect({ to: '/settings/account' });
	}
}

/** The Context Hub opens to context editors, and to members whose groups grant personal skills, on those alone. */
export async function requireContextHubOrPersonalSkillsAccess() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	const access = await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions());
	if (!project || !canRoleManagePersonalSkills(project.userRole, access.features.personalSkills)) {
		throw redirect({ to: '/settings/account' });
	}
}

/** The SQL editor opens to the non-viewers whose groups grant it. */
export async function requireSqlEditorAccess() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || project.userRole === 'viewer') {
		throw redirect({ to: '/' });
	}
	const access = await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions());
	if (!access.features.sqlEditor) {
		throw redirect({ to: '/' });
	}
}

/** Loads whether the file tree is granted before the Context Hub renders, so it opens in the right view. */
export async function requireContextHubAccess() {
	await requireContextAdminOrAdmin();
	await queryClient.ensureQueryData(trpc.userGroup.effectiveAccess.queryOptions());
}

export async function requireNonViewer() {
	const project = await queryClient.ensureQueryData(trpc.project.getCurrent.queryOptions());
	if (!project || project.userRole === 'viewer') {
		throw redirect({ to: '/settings/account' });
	}
}

export async function requireAutomationsEnabled() {
	const config = await queryClient.ensureQueryData(trpc.system.getPublicConfig.queryOptions());
	if (!config.betaAutomationsEnabled) {
		throw redirect({ to: '/' });
	}
}

async function requireOrganizationAdmin() {
	const organization = await queryClient.ensureQueryData(trpc.organization.get.queryOptions());
	if (organization.role !== 'admin') {
		throw redirect({ to: '/settings/account' });
	}
}
