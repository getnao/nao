/* @license Enterprise */

import {
	BUILT_IN_USER_ATTRIBUTES,
	listRowPolicyAttributes,
	normalizeProjectUserAttributes,
	normalizeUserAttributeValues,
	type ProjectUserAttributes,
	readUserAttributeClaim,
	resolveUserAttributeValues,
	type SyncedUserAttributes,
	type UserAttributeDefinition,
	type UserAttributeSource,
	userAttributeSyncKey,
	type UserAttributeValues,
} from '@nao/shared';

import * as accountQueries from '../queries/account.queries';
import { getActualUserRoleInProject } from '../queries/project.queries';
import * as storyViewerDataCacheQueries from '../queries/story-viewer-data-cache.queries';
import * as userAttributeQueries from '../queries/user-attribute.queries';
import { listUserGroups } from '../queries/user-group.queries';
import { HandlerError } from '../utils/error';
import { logger, serializeError } from '../utils/logger';
import { hasFeature, LICENSE_FEATURES } from './license.service';
import { isMicrosoftConfigured } from './microsoft-auth.service';
import { getOidcProviderId, isOidcConfigured } from './oidc-auth.service';
import {
	readDecodedIdTokenClaims,
	readVerifiedOidcIdTokenClaims,
	verifyMicrosoftIdTokenClaims,
} from './sso-token.service';

export type UserAttributeProvider = Exclude<UserAttributeSource, 'manual'>;

export interface UserAttributeSettings {
	definitions: ProjectUserAttributes;
	usage: Record<string, string[]>;
	providers: Record<UserAttributeProvider, boolean>;
}

export interface MemberUserAttributes {
	attributes: MemberUserAttributeRow[];
	canSetValues: boolean;
}

export interface MemberUserAttributeRow {
	name: string;
	kind: UserAttributeDefinition['kind'] | 'built-in';
	source: UserAttributeSource | 'account';
	claim?: string;
	values: readonly string[];
	syncedValues?: string[];
	syncedAt?: string;
	overriddenAt?: string;
}

export type ClaimPreview = { status: 'no-token' } | { status: 'absent' } | { status: 'found'; values: string[] };

const GRAPH_ME_URL = 'https://graph.microsoft.com/v1.0/me';
const GRAPH_PROPERTY_PATTERN = /^[A-Za-z][A-Za-z0-9_]*$/;
const GRAPH_TIMEOUT_MS = 10_000;

interface GraphProfileFields {
	values: Record<string, unknown>;
	unknown: string[];
}

type GraphProfileResponse =
	| { status: 'read'; profile: Record<string, unknown> }
	| { status: 'rejected' }
	| { status: 'failed' };

export async function getUserAttributeSettings(projectId: string): Promise<UserAttributeSettings> {
	const [definitions, groups] = await Promise.all([
		userAttributeQueries.getProjectUserAttributes(projectId),
		listUserGroups(projectId),
	]);
	const usage: Record<string, string[]> = {};
	for (const group of groups) {
		const names = new Set(group.rowPolicies.policies.flatMap(listRowPolicyAttributes));
		for (const name of names) {
			(usage[name] ??= []).push(group.name);
		}
	}
	return {
		definitions: definitions ?? { version: 1, attributes: [] },
		usage,
		providers: { oidc: isOidcConfigured(), microsoft: isMicrosoftConfigured() },
	};
}

export async function saveUserAttributeDefinitions(
	projectId: string,
	definitions: ProjectUserAttributes,
): Promise<ProjectUserAttributes> {
	const normalized = normalizeDefinitions(definitions);
	const current = await userAttributeQueries.getProjectUserAttributes(projectId);
	const unchanged = new Set(current?.attributes.map((attribute) => JSON.stringify(attribute)));
	const onlyRemoves = normalized.attributes.every((attribute) => unchanged.has(JSON.stringify(attribute)));
	if (!onlyRemoves) {
		await assertLicensed(projectId);
	}
	const saved = await userAttributeQueries.updateProjectUserAttributes(projectId, normalized);
	await storyViewerDataCacheQueries.invalidateProjectViewerCaches(projectId);
	return saved;
}

export async function listMemberUserAttributes(projectId: string, userId: string): Promise<MemberUserAttributes> {
	const context = await requireMemberContext(projectId, userId);
	const resolved = resolveUserAttributeValues(context.definitions, context.stored, context.user);
	const builtIns = BUILT_IN_USER_ATTRIBUTES.map(
		(name): MemberUserAttributeRow => ({ name, kind: 'built-in', source: 'account', values: resolved[name] }),
	);
	const defined = context.definitions.attributes.map((definition): MemberUserAttributeRow => {
		const syncKey = userAttributeSyncKey(definition);
		const synced = syncKey ? context.stored.synced[syncKey] : undefined;
		return {
			name: definition.name,
			kind: definition.kind,
			source: definition.source,
			claim: definition.claim,
			values: resolved[definition.name],
			syncedValues: synced?.values,
			syncedAt: synced?.syncedAt,
			overriddenAt: context.stored.overrides[definition.name]?.updatedAt,
		};
	});
	return { attributes: [...defined, ...builtIns], canSetValues: context.isProjectMember };
}

/** Sets the admin value of one attribute; `null` drops it so the synced value applies again. */
export async function setMemberUserAttributeOverride(
	projectId: string,
	userId: string,
	name: string,
	values: readonly string[] | null,
): Promise<void> {
	await assertLicensed(projectId);
	const context = await requireMemberContext(projectId, userId);
	const definition = context.definitions.attributes.find((attribute) => attribute.name === name);
	if (!definition) {
		throw new HandlerError('BAD_REQUEST', `The attribute "${name}" is not defined in this project.`);
	}
	const normalized = values === null ? null : normalizeUserAttributeValues(values);
	if (normalized && definition.kind === 'single' && normalized.length > 1) {
		throw new HandlerError('BAD_REQUEST', `The attribute "${name}" takes a single value.`);
	}
	const isStored = await userAttributeQueries.updateMemberAttributeOverrides(projectId, userId, (current) => {
		const { [name]: _previous, ...rest } = current;
		return normalized ? { ...rest, [name]: { values: normalized, updatedAt: now() } } : rest;
	});
	if (!isStored) {
		throw new HandlerError(
			'BAD_REQUEST',
			'This user reaches the project through their organization role. Add them to the project to set attributes.',
		);
	}
}

export async function resolveMemberUserAttributeValues(
	projectId: string,
	userId: string,
): Promise<UserAttributeValues> {
	const context = await userAttributeQueries.getMemberAttributeContext(projectId, userId);
	if (!context) {
		return {};
	}
	return resolveUserAttributeValues(context.definitions, context.stored, context.user);
}

/**
 * Stores the claims any project reads from this provider at sign-in, on the user so every project they reach sees them.
 * A claim missing from a verified token clears its value so rules fail closed; a token that cannot be verified leaves
 * values untouched.
 */
export async function syncUserAttributesFromSso(userId: string, provider: UserAttributeProvider): Promise<void> {
	try {
		const definitions = (await userAttributeQueries.listAllUserAttributeDefinitions()).filter(
			(definition) => definition.source === provider,
		);
		if (definitions.length === 0) {
			return;
		}
		const claims = await readProviderClaims(userId, provider, definitions);
		if (!claims) {
			return;
		}
		const syncedAt = now();
		await userAttributeQueries.updateUserSyncedAttributes(userId, (current) =>
			applySyncedClaims(current, definitions, claims, syncedAt),
		);
	} catch (error) {
		logger.error('Failed to sync user attributes from the identity provider', {
			source: 'system',
			context: { userId, provider, error: serializeError(error) },
		});
	}
}

/** Reads a claim from the admin's own sign-in token, so they can check a claim path before saving it. */
export async function previewUserAttributeClaim(
	userId: string,
	provider: UserAttributeProvider,
	claim: string,
): Promise<ClaimPreview> {
	const providerId = provider === 'microsoft' ? 'microsoft' : getOidcProviderId();
	const token = await readDecodedIdTokenClaims(userId, providerId);
	if (token.status !== 'decoded') {
		return { status: 'no-token' };
	}
	const values = readUserAttributeClaim(token.claims, claim);
	return values === null ? { status: 'absent' } : { status: 'found', values };
}

function applySyncedClaims(
	current: SyncedUserAttributes,
	definitions: readonly UserAttributeDefinition[],
	claims: ProviderClaims,
	syncedAt: string,
): SyncedUserAttributes {
	const next = { ...current };
	for (const definition of definitions) {
		const syncKey = userAttributeSyncKey(definition);
		if (!syncKey || claims.unknown.has(definition.claim!.split('.')[0])) {
			continue;
		}
		next[syncKey] = { values: readUserAttributeClaim(claims.values, definition.claim!) ?? [], syncedAt };
	}
	return next;
}

interface ProviderClaims {
	values: Record<string, unknown>;
	unknown: Set<string>;
}

async function readProviderClaims(
	userId: string,
	provider: UserAttributeProvider,
	definitions: readonly UserAttributeDefinition[],
): Promise<ProviderClaims | null> {
	if (provider === 'oidc') {
		const token = await readVerifiedOidcIdTokenClaims(userId);
		return token.status === 'verified'
			? { values: token.claims, unknown: new Set() }
			: logUnreadable(userId, token);
	}
	const tokens = await accountQueries.getLoginTokens(userId, 'microsoft');
	const token = await verifyMicrosoftIdTokenClaims(tokens?.idToken ?? null);
	if (token.status !== 'verified') {
		return logUnreadable(userId, token);
	}
	const missing = [
		...new Set(
			definitions
				.map((definition) => definition.claim!.split('.')[0])
				.filter((property) => !(property in token.claims) && GRAPH_PROPERTY_PATTERN.test(property)),
		),
	];
	if (missing.length === 0) {
		return { values: token.claims, unknown: new Set() };
	}
	const profile = await readMicrosoftGraphProfile(tokens, missing);
	return { values: { ...profile.values, ...token.claims }, unknown: new Set(profile.unknown) };
}

/** Entra ID tokens carry few profile fields, so the rest (department, officeLocation…) comes from Graph `/me`. */
async function readMicrosoftGraphProfile(
	tokens: accountQueries.LoginTokens | null,
	properties: string[],
): Promise<GraphProfileFields> {
	const isFresh = !tokens?.accessTokenExpiresAt || tokens.accessTokenExpiresAt.getTime() > Date.now();
	if (!tokens?.accessToken || !isFresh) {
		return { values: {}, unknown: properties };
	}
	return readGraphFields(tokens.accessToken, properties);
}

/**
 * Graph rejects the whole request with a 400 for one unknown field, so only a rejected request is split in halves
 * until the bad fields are isolated: a typo in one project's attribute must not freeze the fields every other
 * attribute reads. Any other failure (timeout, outage, expired token) would fail again, so it stops right away.
 */
async function readGraphFields(accessToken: string, properties: string[]): Promise<GraphProfileFields> {
	const response = await fetchGraphProfile(accessToken, properties);
	if (response.status === 'read') {
		return { values: response.profile, unknown: [] };
	}
	if (response.status === 'failed' || properties.length === 1) {
		return { values: {}, unknown: properties };
	}
	const middle = Math.ceil(properties.length / 2);
	const halves = await Promise.all([
		readGraphFields(accessToken, properties.slice(0, middle)),
		readGraphFields(accessToken, properties.slice(middle)),
	]);
	return {
		values: Object.assign({}, ...halves.map((half) => half.values)),
		unknown: halves.flatMap((half) => half.unknown),
	};
}

async function fetchGraphProfile(accessToken: string, properties: string[]): Promise<GraphProfileResponse> {
	try {
		const url = `${GRAPH_ME_URL}?$select=${properties.map(encodeURIComponent).join(',')}`;
		const response = await fetch(url, {
			headers: { Authorization: `Bearer ${accessToken}` },
			signal: AbortSignal.timeout(GRAPH_TIMEOUT_MS),
		});
		if (response.status === 400) {
			logGraphFailure(properties, new Error('Microsoft Graph rejected the requested fields'));
			return { status: 'rejected' };
		}
		if (!response.ok) {
			throw new Error(`Microsoft Graph profile lookup failed with status ${response.status}`);
		}
		const profile: unknown = await response.json();
		if (!profile || typeof profile !== 'object' || Array.isArray(profile)) {
			throw new Error('Microsoft Graph returned an unexpected profile');
		}
		return { status: 'read', profile: profile as Record<string, unknown> };
	} catch (error) {
		logGraphFailure(properties, error);
		return { status: 'failed' };
	}
}

function logGraphFailure(properties: string[], error: unknown): void {
	logger.warn('Could not read Microsoft Graph profile fields, leaving those user attributes untouched', {
		source: 'system',
		context: { properties, error: serializeError(error) },
	});
}

function logUnreadable(userId: string, token: { status: string }): null {
	logger.warn('Could not verify the ID token, leaving user attributes untouched', {
		source: 'system',
		context: { userId, problem: token.status },
	});
	return null;
}

async function requireMemberContext(projectId: string, userId: string) {
	const [role, context] = await Promise.all([
		getActualUserRoleInProject(projectId, userId),
		userAttributeQueries.getMemberAttributeContext(projectId, userId),
	]);
	if (!role || !context) {
		throw new HandlerError('NOT_FOUND', 'This user has no access to the project.');
	}
	return context;
}

async function assertLicensed(projectId: string): Promise<void> {
	if (!(await hasFeature(LICENSE_FEATURES.rowLevelSecurity, { projectId }))) {
		throw new HandlerError('FORBIDDEN', 'User attributes require an Enterprise license.');
	}
}

function normalizeDefinitions(definitions: ProjectUserAttributes): ProjectUserAttributes {
	try {
		return normalizeProjectUserAttributes(definitions);
	} catch (error) {
		throw new HandlerError('BAD_REQUEST', error instanceof Error ? error.message : 'Invalid user attributes.');
	}
}

function now(): string {
	return new Date().toISOString();
}
