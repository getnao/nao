/* @license Enterprise */

import { existsSync, readFileSync } from 'node:fs';

import { errors as joseErrors, importSPKI, jwtVerify, type KeyObject } from 'jose';

import { env, isCloud } from '../env';
import {
	getOrganizationLicenseToken,
	getProjectOrganizationLicenseToken,
	type OrganizationLicenseToken,
} from '../queries/organization-license.queries';
import {
	LICENSE_ALL_FEATURES,
	LICENSE_FEATURES,
	type LicenseFeature,
	type LicenseScope,
	type NaoLicense,
} from '../types/license';
import { fromPromise, repeatInBackground } from '../utils/effect-runtime';
import { LICENSES_BASE_URL } from './license-endpoints';
import { getBundledPublicKey } from './license-public-key';

export type { LicenseFeature, LicenseScope, LicenseStatus, NaoLicense } from '../types/license';
export { LICENSE_ALL_FEATURES, LICENSE_FEATURES, LICENSE_STATUSES } from '../types/license';

const LICENSE_ISSUER = 'getnao';
const LICENSE_ALGORITHM = 'EdDSA';

const ONLINE_CHECK_INTERVAL_MS = 12 * 60 * 60 * 1000;
const ONLINE_CHECK_TIMEOUT_MS = 10_000;
const ORG_LICENSE_TOKEN_CACHE_TTL_MS = 60_000;
const ORG_LICENSE_TOKEN_CACHE_MAX_ENTRIES = 1_000;

/**
 * Hard cutoff for enterprise features past the license's own `exp` claim.
 * Anchoring the grace to the (signed, untamperable) license expiry — rather
 * than to a "last successful check" timestamp — means a server restart or a
 * tampered DB cannot extend the window. The license JWT itself carries the
 * end-of-grace timestamp.
 */
const POST_EXPIRY_GRACE_MS = 7 * 24 * 60 * 60 * 1000;

type OnlineVerdict = 'active' | 'inactive';

let licensePromise: Promise<NaoLicense | null> | null = null;
const organizationLicenseVerifications = new Map<string, Promise<NaoLicense | null>>();
const organizationLicenseTokenCache = new Map<
	string,
	{ expiresAt: number; token: Promise<OrganizationLicenseToken | null> }
>();
let publicKeyPromise: Promise<KeyObject | CryptoKey> | null = null;
let publicKeyPem: string | null = null;
let onlineVerdict: OnlineVerdict | null = null;
let stopHeartbeat: (() => Promise<void>) | null = null;

export function getLicense(): Promise<NaoLicense | null> {
	if (!licensePromise) {
		licensePromise = loadAndVerifyLicense();
	}
	return licensePromise;
}

/**
 * Single entry point for Enterprise feature checks. Unscoped checks only consult the instance
 * license, which suits features configured server-wide (SSO, white label). Scoped checks also
 * honour the signed license a cloud organization stores, bound to it by its `orgId` claim.
 */
export async function hasFeature(feature: LicenseFeature, scope?: LicenseScope): Promise<boolean> {
	return isFeatureLicensed(feature, await findActiveOrganizationLicense(scope));
}

export async function getFeatureAvailability(scope?: LicenseScope): Promise<Record<LicenseFeature, boolean>> {
	const organizationLicense = await findActiveOrganizationLicense(scope);
	const features = Object.values(LICENSE_FEATURES);
	const entries = await Promise.all(
		features.map(async (feature) => [feature, await isFeatureLicensed(feature, organizationLicense)]),
	);
	return Object.fromEntries(entries) as Record<LicenseFeature, boolean>;
}

/** Verified license for an organization, or null when the token is forged, malformed or bound to another one. */
export async function verifyOrganizationLicense(orgId: string, token: string): Promise<NaoLicense | null> {
	let verification = organizationLicenseVerifications.get(token);
	if (!verification) {
		verification = verifyLicenseToken(token, 'Organization license');
		organizationLicenseVerifications.set(token, verification);
	}
	const license = await verification;
	return license?.orgId === orgId ? license : null;
}

export function isLicenseExpired(license: NaoLicense): boolean {
	return license.expiresAt.getTime() <= Date.now();
}

/**
 * Start the in-process online verification heartbeat. Kicks off an immediate
 * check then schedules one every 12h. Independent of the generic scheduler so
 * a customer cannot disable license verification by tampering with the
 * `scheduled_job` table.
 *
 * Does nothing when `NAO_LICENSE` is absent or the signed license is offline —
 * OSS installs and offline enterprise licenses should never phone home.
 */
export async function startLicenseHeartbeat(): Promise<void> {
	if (stopHeartbeat || !env.NAO_LICENSE) {
		return;
	}
	const license = await getLicense();
	if (!license || license.isOffline) {
		return;
	}
	stopHeartbeat = repeatInBackground(
		'License online check',
		fromPromise(() => refreshLicenseOnline()),
		ONLINE_CHECK_INTERVAL_MS,
		{ immediately: true },
	);
}

export function stopLicenseHeartbeat(): void {
	void stopHeartbeat?.();
	stopHeartbeat = null;
}

export function resetLicenseCache(): void {
	licensePromise = null;
	onlineVerdict = null;
	organizationLicenseVerifications.clear();
	organizationLicenseTokenCache.clear();
}

export function invalidateOrganizationLicenseCache(): void {
	organizationLicenseTokenCache.clear();
}

/**
 * Hit the licenses server and update the in-memory verdict on success. The
 * server's response is a signed JWT (EdDSA, same key as the license token),
 * so a customer who blackholes `licenses.getnao.io` to a fake server cannot
 * forge a positive verdict — they would need the private key. On any
 * verification failure (signature, expiry, issuer, subscription binding) we
 * leave the cached verdict untouched: revocation is sticky, and a transient
 * outage can never silently re-activate a previously revoked license.
 */
export async function refreshLicenseOnline(): Promise<void> {
	const license = await getLicense();
	if (!license || license.isOffline) {
		return;
	}

	const url = `${LICENSES_BASE_URL}/api/licenses/${license.subscriptionId}/validate/`;
	let response: Response;
	try {
		response = await fetch(url, { signal: AbortSignal.timeout(ONLINE_CHECK_TIMEOUT_MS) });
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.warn(`[license] online verification request failed: ${message}`);
		return;
	}

	let token: string | undefined;
	try {
		const body = (await response.json()) as { token?: unknown };
		token = typeof body.token === 'string' ? body.token : undefined;
	} catch {
		console.warn(`[license] online verification: malformed response (HTTP ${response.status})`);
		return;
	}

	if (!token) {
		console.warn(`[license] online verification: response missing signed token (HTTP ${response.status})`);
		return;
	}

	const verdict = await verifyValidateToken(token, license.subscriptionId);
	if (!verdict) {
		return;
	}

	onlineVerdict = verdict.valid && verdict.isActive ? 'active' : 'inactive';

	if (onlineVerdict === 'inactive') {
		const reason = verdict.reason ?? 'revoked or expired';
		console.warn(`[license] ${license.subscriptionId} reported as inactive (${reason})`);
	} else {
		updateCachedLicenseFromOnlineVerdict(license, verdict);
		console.log(`[license] ${license.subscriptionId} verified online: active`);
	}
}

interface ValidateVerdict {
	valid: boolean;
	isActive: boolean;
	expiresAt?: Date;
	features?: LicenseFeature[];
	reason?: string;
}

async function verifyValidateToken(token: string, expectedSubscriptionId: string): Promise<ValidateVerdict | null> {
	try {
		const payload = await verifySignedToken(token);

		// CRITICAL: reject a verdict bound to a different subscription. Without
		// this, an attacker holding any valid positive response (e.g. captured
		// from a public test instance, or their own legitimate license) could
		// replay it as the customer's verdict.
		if (typeof payload.subscriptionId !== 'string' || payload.subscriptionId !== expectedSubscriptionId) {
			console.warn(`[license] online verification: subscriptionId mismatch (expected ${expectedSubscriptionId})`);
			return null;
		}

		return {
			valid: payload.valid === true,
			isActive: payload.isActive === true,
			expiresAt: parseOptionalExpiresAt(payload.expiresAt),
			features: parseOptionalFeatures(payload.features),
			reason: typeof payload.reason === 'string' ? payload.reason : undefined,
		};
	} catch (err) {
		const message = err instanceof Error ? err.message : String(err);
		console.warn(`[license] online verification: token verification failed: ${message}`);
		return null;
	}
}

/**
 * Fold a positive verdict back into the cached license so a subscription renewed
 * on the licenses server takes effect without re-issuing the license file. The
 * expiry is only ever pushed further out — shortening it is left to the
 * `isActive` flag, so a replayed stale verdict can never cut a license short.
 */
function updateCachedLicenseFromOnlineVerdict(license: NaoLicense, verdict: ValidateVerdict): void {
	const expiresAt = pickLatestExpiry(license.expiresAt, verdict.expiresAt);
	if (expiresAt !== license.expiresAt) {
		console.log(`[license] ${license.subscriptionId} renewed online until ${expiresAt.toISOString()}`);
	}

	licensePromise = Promise.resolve({
		...license,
		expiresAt,
		features: verdict.features ?? license.features,
	});
}

function pickLatestExpiry(current: Date, renewed: Date | undefined): Date {
	if (!renewed || renewed.getTime() <= current.getTime()) {
		return current;
	}
	return renewed;
}

async function hasInstanceFeature(feature: LicenseFeature): Promise<boolean> {
	const license = await getLicense();
	if (!license) {
		return false;
	}
	if (isLicenseExpiredForFeatureChecks(license)) {
		return false;
	}
	if (onlineVerdict === 'inactive') {
		return false;
	}
	return license.features.includes(feature);
}

async function isFeatureLicensed(feature: LicenseFeature, organizationLicense: NaoLicense | null): Promise<boolean> {
	return (await hasInstanceFeature(feature)) || (organizationLicense?.features.includes(feature) ?? false);
}

/** Organization licenses have no online check yet, so their expiry is a hard cutoff without grace. */
async function findActiveOrganizationLicense(scope: LicenseScope | undefined): Promise<NaoLicense | null> {
	if (scope === undefined || !isCloud) {
		return null;
	}
	const organization = await findOrganizationLicenseToken(scope);
	if (!organization?.license) {
		return null;
	}
	const license = await verifyOrganizationLicense(organization.orgId, organization.license);
	return license && !isLicenseExpired(license) ? license : null;
}

function findOrganizationLicenseToken(scope: LicenseScope): Promise<OrganizationLicenseToken | null> {
	const cacheKey = 'orgId' in scope ? `org:${scope.orgId}` : `project:${scope.projectId}`;
	const now = Date.now();
	const cached = organizationLicenseTokenCache.get(cacheKey);
	if (cached && cached.expiresAt > now) {
		return cached.token;
	}
	if (organizationLicenseTokenCache.size >= ORG_LICENSE_TOKEN_CACHE_MAX_ENTRIES) {
		for (const [key, entry] of organizationLicenseTokenCache) {
			if (entry.expiresAt <= now) {
				organizationLicenseTokenCache.delete(key);
			}
		}
		if (organizationLicenseTokenCache.size >= ORG_LICENSE_TOKEN_CACHE_MAX_ENTRIES) {
			organizationLicenseTokenCache.clear();
		}
	}
	const token =
		'orgId' in scope
			? getOrganizationLicenseToken(scope.orgId)
			: getProjectOrganizationLicenseToken(scope.projectId);
	organizationLicenseTokenCache.set(cacheKey, { expiresAt: now + ORG_LICENSE_TOKEN_CACHE_TTL_MS, token });
	token.catch(() => {
		if (organizationLicenseTokenCache.get(cacheKey)?.token === token) {
			organizationLicenseTokenCache.delete(cacheKey);
		}
	});
	return token;
}

async function loadAndVerifyLicense(): Promise<NaoLicense | null> {
	const token = readLicenseToken();
	if (!token) {
		return null;
	}

	const license = await verifyLicenseToken(token, 'NAO_LICENSE');
	if (license?.orgId) {
		console.error('[license] NAO_LICENSE is bound to an organization and cannot license the whole instance.');
		return null;
	}
	return license;
}

async function verifyLicenseToken(token: string, label: string): Promise<NaoLicense | null> {
	try {
		return parseLicensePayload(await verifySignedToken(token), label);
	} catch (err) {
		logLicenseError(err, label);
		// jose validates the JWS signature before checking claims, so on JWTExpired
		// the payload is already trusted. Surface it so callers can distinguish an
		// expired license (signature OK, exp passed) from a truly invalid one
		// (bad signature, tampered, missing claims, key mismatch).
		if (err instanceof joseErrors.JWTExpired) {
			return parseLicensePayload(err.payload, label);
		}
		return null;
	}
}

/** Matches a compact JWS: three base64url segments separated by dots. */
const JWT_SHAPE = /^[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+$/;

function readLicenseToken(): string | null {
	const value = env.NAO_LICENSE;
	if (!value) {
		return null;
	}

	if (JWT_SHAPE.test(value)) {
		return value;
	}

	if (!existsSync(value)) {
		console.error(`[license] NAO_LICENSE file not found: ${value}`);
		return null;
	}

	const token = readFileSync(value, 'utf-8').trim();
	return token.length > 0 ? token : null;
}

async function importLicensePublicKey(): Promise<KeyObject | CryptoKey> {
	const pem = getBundledPublicKey();
	if (!publicKeyPromise || publicKeyPem !== pem) {
		publicKeyPem = pem;
		publicKeyPromise = importSPKI(pem, LICENSE_ALGORITHM);
	}
	return publicKeyPromise;
}

async function verifySignedToken(token: string): Promise<Record<string, unknown>> {
	const publicKey = await importLicensePublicKey();
	const { payload } = await jwtVerify(token, publicKey, {
		issuer: LICENSE_ISSUER,
		algorithms: [LICENSE_ALGORITHM],
	});
	return payload;
}

function parseLicensePayload(payload: Record<string, unknown>, label: string): NaoLicense | null {
	const subscriptionId = typeof payload.subscriptionId === 'string' ? payload.subscriptionId : null;
	const companyName = typeof payload.companyName === 'string' ? payload.companyName : null;
	const exp = typeof payload.exp === 'number' ? payload.exp : null;
	const iat = typeof payload.iat === 'number' ? payload.iat : null;

	if (!subscriptionId || !companyName || exp === null || iat === null) {
		console.error(`[license] ${label} is missing required claims`);
		return null;
	}

	return {
		subscriptionId,
		companyName,
		orgId: typeof payload.orgId === 'string' && payload.orgId.length > 0 ? payload.orgId : null,
		isOffline: Boolean(payload.isOffline),
		expiresAt: new Date(exp * 1000),
		issuedAt: new Date(iat * 1000),
		features: parseFeatures(payload.features),
	};
}

function isLicenseExpiredForFeatureChecks(license: NaoLicense): boolean {
	const graceMs = license.isOffline ? 0 : POST_EXPIRY_GRACE_MS;
	return Date.now() > license.expiresAt.getTime() + graceMs;
}

function parseFeatures(value: unknown): LicenseFeature[] {
	if (!Array.isArray(value)) {
		return [];
	}
	const known = Object.values(LICENSE_FEATURES);
	if (value.includes(LICENSE_ALL_FEATURES)) {
		return [...known];
	}
	const knownSet = new Set<string>(known);
	return value.filter((item): item is LicenseFeature => typeof item === 'string' && knownSet.has(item));
}

function parseOptionalExpiresAt(value: unknown): Date | undefined {
	if (typeof value !== 'string') {
		return undefined;
	}
	const parsed = new Date(value);
	return Number.isNaN(parsed.getTime()) ? undefined : parsed;
}

function parseOptionalFeatures(value: unknown): LicenseFeature[] | undefined {
	if (value === undefined) {
		return undefined;
	}
	return parseFeatures(value);
}

function logLicenseError(err: unknown, label: string): void {
	if (err instanceof joseErrors.JWTExpired) {
		console.error(`[license] ${label} has expired.`);
		return;
	}
	if (err instanceof joseErrors.JWSSignatureVerificationFailed) {
		console.error(`[license] ${label} signature verification failed — the token has been altered.`);
		return;
	}
	if (err instanceof joseErrors.JWTClaimValidationFailed) {
		console.error(`[license] ${label} claim invalid: ${err.message}`);
		return;
	}
	const message = err instanceof Error ? err.message : String(err);
	console.error(`[license] Failed to verify ${label}: ${message}`);
}
