import { describe, expect, it } from 'vitest';

import { buildEntraIssuer, isEntraTenantId, readEntraTenantId } from '../src/entra';

const TENANT_ID = '72f988bf-86f1-41af-91ab-2d7cd011db47';

describe('Microsoft Entra ID issuer', () => {
	it('builds the tenant issuer in the lowercase form Microsoft publishes', () => {
		expect(buildEntraIssuer(` ${TENANT_ID.toUpperCase()} `)).toBe(
			`https://login.microsoftonline.com/${TENANT_ID}/v2.0`,
		);
	});

	it.each([
		[`https://login.microsoftonline.com/${TENANT_ID}/v2.0`, TENANT_ID],
		[`https://login.microsoftonline.com/${TENANT_ID.toUpperCase()}/v2.0/`, TENANT_ID],
		['https://login.microsoftonline.com/common/v2.0', null],
		[`https://login.microsoftonline.com.attacker.example/${TENANT_ID}/v2.0`, null],
		['https://acme.okta.com/oauth2/default', null],
	])('reads the tenant of %s as %s', (issuer, tenantId) => {
		expect(readEntraTenantId(issuer)).toBe(tenantId);
	});

	it.each([
		[TENANT_ID, true],
		['common', false],
		['organizations', false],
		['acme.onmicrosoft.com', false],
	])('accepts %s as a tenant ID: %s', (value, isValid) => {
		expect(isEntraTenantId(value)).toBe(isValid);
	});
});
