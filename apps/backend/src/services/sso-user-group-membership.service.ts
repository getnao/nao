/* @license Enterprise */

import type { SsoGroupProvider } from '@nao/shared';

import { env } from '../env';
import {
	hasSsoUserGroupSyncState,
	reconcileSsoUserGroupMemberships,
} from '../queries/sso-user-group-membership.queries';
import { logger, serializeError } from '../utils/logger';
import { parseOidcGroupNaoGroupMapping, readGroupsClaim } from '../utils/sso-group-mapping';
import { hasFeature, LICENSE_FEATURES } from './license.service';
import { isOidcConfigured } from './oidc-auth.service';
import { DEFAULT_GROUPS_CLAIM } from './sso-group-mapping.service';
import { readVerifiedOidcIdTokenClaims } from './sso-token.service';

export async function syncUserGroupsFromOidc(userId: string): Promise<void> {
	try {
		if (!isOidcConfigured() || !(await canSyncUserGroups(userId, 'oidc', env.OIDC_GROUP_NAO_GROUP_MAPPING))) {
			return;
		}

		const token = await readVerifiedOidcIdTokenClaims(userId);
		if (token.status !== 'verified') {
			logger.warn('Could not read the OIDC groups claim, leaving User Group memberships untouched', {
				source: 'system',
				context: { userId, problem: token.status },
			});
			return;
		}

		await reconcileUserGroupsFromClaims(userId, 'oidc', token.claims, {
			claimName: env.OIDC_GROUPS_CLAIM ?? DEFAULT_GROUPS_CLAIM,
			envMapping: env.OIDC_GROUP_NAO_GROUP_MAPPING,
		});
	} catch (error) {
		logger.error('Failed to sync User Group memberships from OIDC', {
			source: 'system',
			context: { userId, error: serializeError(error) },
		});
	}
}

/** The claims were verified by the JWT sign-in that is calling, so they are not read back from the database. */
export async function syncUserGroupsFromJwt(userId: string, claims: Record<string, unknown>): Promise<void> {
	try {
		if (!env.JWT_AUTH_ENABLED || !(await canSyncUserGroups(userId, 'jwt', env.JWT_AUTH_GROUP_NAO_GROUP_MAPPING))) {
			return;
		}

		await reconcileUserGroupsFromClaims(userId, 'jwt', claims, {
			claimName: env.JWT_AUTH_GROUPS_CLAIM,
			envMapping: env.JWT_AUTH_GROUP_NAO_GROUP_MAPPING,
		});
	} catch (error) {
		logger.error('Failed to sync User Group memberships from JWT', {
			source: 'system',
			context: { userId, error: serializeError(error) },
		});
	}
}

async function reconcileUserGroupsFromClaims(
	userId: string,
	provider: SsoGroupProvider,
	claims: Record<string, unknown>,
	{ claimName, envMapping }: { claimName: string; envMapping: string | undefined },
): Promise<void> {
	const claim = readGroupsClaim(claims, claimName);
	if (claim.status !== 'valid') {
		logger.warn('The groups claim is unavailable, leaving User Group memberships untouched', {
			source: 'system',
			context: { userId, provider, claimName, problem: claim.status },
		});
		return;
	}

	const envMappings = parseOidcGroupNaoGroupMapping(envMapping);
	if (envMappings.status === 'invalid') {
		logger.error('Invalid User Group mapping, leaving memberships untouched', {
			source: 'system',
			context: { provider, problem: envMappings.problem },
		});
		return;
	}
	await reconcileSsoUserGroupMemberships(userId, provider, claim.groups, {
		hasUnlimitedUserGroups: await hasFeature(LICENSE_FEATURES.userGroups),
		oidcMappings: envMappings.mappings,
	});
}

async function canSyncUserGroups(
	userId: string,
	provider: SsoGroupProvider,
	envMapping: string | undefined,
): Promise<boolean> {
	if (!(await hasFeature(LICENSE_FEATURES.sso))) {
		return false;
	}
	const envMappings = parseOidcGroupNaoGroupMapping(envMapping);
	if (envMappings.status === 'valid' && envMappings.mappings.length > 0) {
		return true;
	}
	return hasSsoUserGroupSyncState(userId, provider);
}
