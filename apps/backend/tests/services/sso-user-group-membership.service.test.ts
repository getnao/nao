import { beforeEach, describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	env: {} as Record<string, string | boolean | undefined>,
	hasFeature: vi.fn(),
	hasSyncState: vi.fn(),
	readClaims: vi.fn(),
	reconcile: vi.fn(),
	logger: {
		error: vi.fn(),
		warn: vi.fn(),
	},
}));

vi.mock('../../src/env', () => ({ env: mocks.env }));
vi.mock('../../src/services/oidc-auth.service', () => ({
	getOidcProviderId: () => 'okta',
	isOidcConfigured: () => true,
}));
vi.mock('../../src/services/license.service', () => ({
	hasFeature: mocks.hasFeature,
	LICENSE_FEATURES: { sso: 'sso', userGroups: 'user-groups' },
}));
vi.mock('../../src/queries/sso-user-group-membership.queries', () => ({
	hasSsoUserGroupSyncState: mocks.hasSyncState,
	reconcileSsoUserGroupMemberships: mocks.reconcile,
}));
vi.mock('../../src/services/sso-group-mapping.service', () => ({
	DEFAULT_GROUPS_CLAIM: 'groups',
}));
vi.mock('../../src/services/sso-token.service', () => ({
	readVerifiedOidcIdTokenClaims: mocks.readClaims,
}));
vi.mock('../../src/utils/logger', () => ({
	logger: mocks.logger,
	serializeError: (error: unknown) => ({ message: error instanceof Error ? error.message : String(error) }),
}));

import { syncUserGroupsFromJwt, syncUserGroupsFromOidc } from '../../src/services/sso-user-group-membership.service';

beforeEach(() => {
	mocks.env.OIDC_GROUPS_CLAIM = undefined;
	mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = undefined;
	mocks.env.JWT_AUTH_ENABLED = true;
	mocks.env.JWT_AUTH_GROUPS_CLAIM = 'roles';
	mocks.env.JWT_AUTH_GROUP_NAO_GROUP_MAPPING = undefined;
	mocks.hasFeature.mockReset().mockResolvedValue(true);
	mocks.hasSyncState.mockReset().mockResolvedValue(true);
	mocks.readClaims.mockReset();
	mocks.reconcile.mockReset().mockResolvedValue(undefined);
	mocks.logger.error.mockReset();
	mocks.logger.warn.mockReset();
});

describe('syncUserGroupsFromOidc', () => {
	it('reconciles valid groups case-insensitively and treats an empty claim as authoritative', async () => {
		mocks.readClaims.mockResolvedValueOnce({ status: 'verified', claims: { groups: ['Finance'] } });
		await syncUserGroupsFromOidc('user-1');
		expect(mocks.readClaims).toHaveBeenLastCalledWith('user-1');
		expect(mocks.reconcile).toHaveBeenLastCalledWith('user-1', 'oidc', ['Finance'], {
			hasUnlimitedUserGroups: true,
			oidcMappings: [],
		});

		mocks.readClaims.mockResolvedValueOnce({ status: 'verified', claims: { groups: [] } });
		await syncUserGroupsFromOidc('user-1');
		expect(mocks.reconcile).toHaveBeenLastCalledWith('user-1', 'oidc', [], {
			hasUnlimitedUserGroups: true,
			oidcMappings: [],
		});
	});

	it.each([
		['missing', { status: 'verified', claims: {} }],
		['malformed', { status: 'verified', claims: { groups: 42 } }],
		['invalid token', { status: 'invalid' }],
		['verification unavailable', { status: 'unavailable' }],
		['no token', { status: 'no-token' }],
	])('preserves memberships when the claim is %s', async (_name, token) => {
		mocks.readClaims.mockResolvedValue(token);
		await expect(syncUserGroupsFromOidc('user-1')).resolves.toBeUndefined();
		expect(mocks.reconcile).not.toHaveBeenCalled();
		expect(mocks.logger.warn).toHaveBeenCalledOnce();
	});

	it('requires SSO and passes the unlimited-groups entitlement to reconciliation', async () => {
		mocks.hasFeature.mockImplementation((feature: string) => Promise.resolve(feature !== 'sso'));
		await syncUserGroupsFromOidc('user-1');
		expect(mocks.hasFeature).toHaveBeenCalledTimes(1);
		expect(mocks.readClaims).not.toHaveBeenCalled();

		mocks.hasFeature
			.mockReset()
			.mockImplementation((feature: string) => Promise.resolve(feature !== 'user-groups'));
		mocks.readClaims.mockResolvedValue({ status: 'verified', claims: { groups: ['Finance'] } });
		await syncUserGroupsFromOidc('user-1');
		expect(mocks.hasFeature).toHaveBeenCalledTimes(2);
		expect(mocks.hasFeature).toHaveBeenNthCalledWith(1, 'sso');
		expect(mocks.hasFeature).toHaveBeenNthCalledWith(2, 'user-groups');
		expect(mocks.reconcile).toHaveBeenCalledWith('user-1', 'oidc', ['Finance'], {
			hasUnlimitedUserGroups: false,
			oidcMappings: [],
		});
	});

	it('syncs env-only mappings and passes their normalized values', async () => {
		mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = ' Finance : * : Analysts ';
		mocks.hasSyncState.mockResolvedValue(false);
		mocks.readClaims.mockResolvedValue({ status: 'verified', claims: { groups: ['FINANCE'] } });

		await syncUserGroupsFromOidc('user-1');

		expect(mocks.reconcile).toHaveBeenCalledWith('user-1', 'oidc', ['FINANCE'], {
			hasUnlimitedUserGroups: true,
			oidcMappings: [{ oidcGroup: 'finance', projectScope: '*', naoUserGroup: 'analysts' }],
		});
	});

	it('skips when no mapping or stale membership exists', async () => {
		mocks.hasSyncState.mockResolvedValue(false);
		await syncUserGroupsFromOidc('user-1');
		expect(mocks.readClaims).not.toHaveBeenCalled();
	});

	it('logs failures without rejecting login', async () => {
		mocks.readClaims.mockRejectedValue(new Error('token read failed'));
		await expect(syncUserGroupsFromOidc('user-1')).resolves.toBeUndefined();
		expect(mocks.logger.error).toHaveBeenCalledWith('Failed to sync User Group memberships from OIDC', {
			source: 'system',
			context: { userId: 'user-1', error: { message: 'token read failed' } },
		});
	});
});

describe('syncUserGroupsFromJwt', () => {
	it('reconciles the groups of the verified claims under the JWT provider and its own env mapping', async () => {
		mocks.env.OIDC_GROUP_NAO_GROUP_MAPPING = 'finance:*:Managers';
		mocks.env.JWT_AUTH_GROUP_NAO_GROUP_MAPPING = 'Finance:*:Analysts';
		mocks.hasSyncState.mockResolvedValue(false);

		await syncUserGroupsFromJwt('user-1', { groups: ['ignored'], roles: ['FINANCE'] });

		expect(mocks.readClaims).not.toHaveBeenCalled();
		expect(mocks.reconcile).toHaveBeenCalledWith('user-1', 'jwt', ['FINANCE'], {
			hasUnlimitedUserGroups: true,
			oidcMappings: [{ oidcGroup: 'finance', projectScope: '*', naoUserGroup: 'analysts' }],
		});
	});

	it('does nothing when JWT sign-in is disabled', async () => {
		mocks.env.JWT_AUTH_ENABLED = false;

		await syncUserGroupsFromJwt('user-1', { roles: ['finance'] });

		expect(mocks.reconcile).not.toHaveBeenCalled();
	});
});
