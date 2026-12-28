const TENANT_ID = '[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}';
const TENANT_ID_PATTERN = new RegExp(`^${TENANT_ID}$`, 'i');
const ISSUER_PATTERN = new RegExp(`^https://login\\.microsoftonline\\.com/(${TENANT_ID})/v2\\.0/?$`, 'i');

/** A directory (tenant) ID. `common` and `organizations` are refused: they would let any Microsoft tenant sign in. */
export function isEntraTenantId(value: string): boolean {
	return TENANT_ID_PATTERN.test(value.trim());
}

export function buildEntraIssuer(tenantId: string): string {
	return `https://login.microsoftonline.com/${tenantId.trim().toLowerCase()}/v2.0`;
}

/** The tenant of a Microsoft Entra ID issuer, or null for any other identity provider. */
export function readEntraTenantId(issuer: string): string | null {
	return ISSUER_PATTERN.exec(issuer)?.[1].toLowerCase() ?? null;
}
