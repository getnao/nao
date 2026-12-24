import { beforeEach, describe, expect, it, vi } from 'vitest';

import {
	requireAdminNonCloud,
	requireAdvancedSettingsAccess,
	requireContextAdminOrAdmin,
	requireContextHubOrPersonalSkillsAccess,
	requireSqlEditorAccess,
} from '@/lib/route-guards';

const mocks = vi.hoisted(() => ({
	ensureQueryData: vi.fn(),
}));

vi.mock('@/main', () => ({
	queryClient: {
		ensureQueryData: mocks.ensureQueryData,
	},
	trpc: {
		organization: {
			get: {
				queryOptions: () => ({ queryKey: ['organization.get'] }),
			},
		},
		project: {
			getCurrent: {
				queryOptions: () => ({ queryKey: ['project.getCurrent'] }),
			},
		},
		system: {
			getPublicConfig: {
				queryOptions: () => ({ queryKey: ['system.getPublicConfig'] }),
			},
		},
		userGroup: {
			effectiveAccess: {
				queryOptions: () => ({ queryKey: ['userGroup.effectiveAccess'] }),
			},
		},
	},
}));

describe('requireContextAdminOrAdmin', () => {
	beforeEach(() => {
		mocks.ensureQueryData.mockReset();
	});

	it.each(['admin', 'context_admin'])('allows a project %s without organization membership', async (userRole) => {
		mocks.ensureQueryData.mockResolvedValueOnce({ userRole });

		await expect(requireContextAdminOrAdmin()).resolves.toBeUndefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(1);
	});

	it('redirects a regular project user', async () => {
		mocks.ensureQueryData.mockResolvedValueOnce({ userRole: 'user' });

		await expect(requireContextAdminOrAdmin()).rejects.toBeDefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(1);
	});
});

describe('parallel route guards', () => {
	beforeEach(() => {
		mocks.ensureQueryData.mockReset();
	});

	it('fetches project and effective access in parallel for advanced settings', async () => {
		mockQueries({
			'project.getCurrent': { userRole: 'user' },
			'userGroup.effectiveAccess': { canSeeAdvancedSettings: true },
		});

		await expect(requireAdvancedSettingsAccess('/settings/project')).resolves.toBeUndefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(2);
	});

	it('redirects from advanced settings when access is denied', async () => {
		mockQueries({
			'project.getCurrent': { userRole: 'user' },
			'userGroup.effectiveAccess': { canSeeAdvancedSettings: false },
		});

		await expect(requireAdvancedSettingsAccess('/settings/project')).rejects.toBeDefined();
	});

	it.each(['/settings/account', '/settings/connectors', '/settings/notifications'])(
		'opens %s to users without advanced settings',
		async (page) => {
			mockQueries({
				'project.getCurrent': { userRole: 'user' },
				'userGroup.effectiveAccess': { canSeeAdvancedSettings: false },
			});

			await expect(requireAdvancedSettingsAccess(page)).resolves.toBeUndefined();
		},
	);

	it('checks admin role and non-cloud mode in parallel', async () => {
		mockQueries({
			'project.getCurrent': { userRole: 'admin' },
			'system.getPublicConfig': { naoMode: 'self-hosted' },
		});

		await expect(requireAdminNonCloud()).resolves.toBeUndefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(2);
	});

	it('checks sql editor access using parallel project and group queries', async () => {
		mockQueries({
			'project.getCurrent': { userRole: 'user' },
			'userGroup.effectiveAccess': { features: { sqlEditor: true } },
		});

		await expect(requireSqlEditorAccess()).resolves.toBeUndefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(2);
	});

	it('allows context hub access when personal skills are granted', async () => {
		mockQueries({
			'project.getCurrent': { userRole: 'user' },
			'userGroup.effectiveAccess': { features: { personalSkills: true } },
		});

		await expect(requireContextHubOrPersonalSkillsAccess()).resolves.toBeUndefined();
		expect(mocks.ensureQueryData).toHaveBeenCalledTimes(2);
	});
});

function mockQueries(responses: Record<string, unknown>) {
	mocks.ensureQueryData.mockImplementation(async (options: { queryKey?: string[] }) => {
		const key = options.queryKey?.[0];
		return key ? responses[key] : undefined;
	});
}
