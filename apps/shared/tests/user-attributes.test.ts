import { describe, expect, it } from 'vitest';

import {
	normalizeProjectUserAttributes,
	parseStoredMemberUserAttributes,
	readUserAttributeClaim,
	resolveUserAttributeValues,
	type UserAttributeDefinition,
} from '../src/user-attributes';

const user = { id: 'user-1', email: 'ada@example.com' };

describe('user attributes', () => {
	it('sorts definitions and drops the claim of admin-set attributes', () => {
		expect(
			normalizeProjectUserAttributes({
				version: 1,
				attributes: [
					{ name: 'region', kind: 'list', source: 'microsoft', claim: ' officeLocation ' },
					{ name: 'company', kind: 'single', source: 'manual', claim: 'ignored' },
				],
			}),
		).toEqual({
			version: 1,
			attributes: [
				{ name: 'company', kind: 'single', source: 'manual' },
				{ name: 'region', kind: 'list', source: 'microsoft', claim: 'officeLocation' },
			],
		});
	});

	it.each([
		{ attribute: { name: 'Region', kind: 'single', source: 'manual' }, error: 'not a valid attribute name' },
		{ attribute: { name: 'email', kind: 'single', source: 'manual' }, error: 'built-in' },
		{ attribute: { name: 'region', kind: 'many', source: 'manual' }, error: 'Invalid kind' },
		{ attribute: { name: 'region', kind: 'single', source: 'okta' }, error: 'Invalid source' },
		{ attribute: { name: 'region', kind: 'single', source: 'oidc' }, error: 'needs the claim' },
		{ attribute: { name: 'region', kind: 'single', source: 'oidc', claim: 'a..b' }, error: 'needs the claim' },
	])('rejects $attribute', ({ attribute, error }) => {
		expect(() =>
			normalizeProjectUserAttributes({ version: 1, attributes: [attribute as UserAttributeDefinition] }),
		).toThrow(error);
	});

	it('rejects duplicate names', () => {
		const attribute: UserAttributeDefinition = { name: 'region', kind: 'single', source: 'manual' };
		expect(() => normalizeProjectUserAttributes({ version: 1, attributes: [attribute, attribute] })).toThrow(
			'unique',
		);
	});

	it('resolves overrides over synced values, keeps one value for single attributes and adds built-ins', () => {
		const definitions = {
			version: 1 as const,
			attributes: [
				{ name: 'company', kind: 'single' as const, source: 'oidc' as const, claim: 'company' },
				{ name: 'regions', kind: 'list' as const, source: 'microsoft' as const, claim: 'regions' },
				{ name: 'team', kind: 'single' as const, source: 'manual' as const },
			],
		};
		const stored = parseStoredMemberUserAttributes(
			JSON.stringify({
				company: { synced: { values: ['acme', 'globex'], syncedAt: '2026-12-01T00:00:00.000Z' } },
				regions: {
					synced: { values: ['EU'], syncedAt: '2026-12-01T00:00:00.000Z' },
					override: { values: ['EU', 'US'], updatedAt: '2026-12-02T00:00:00.000Z' },
				},
				removed: { override: { values: ['x'], updatedAt: '2026-12-02T00:00:00.000Z' } },
			}),
		);

		expect(resolveUserAttributeValues(definitions, stored, user)).toEqual({
			email: ['ada@example.com'],
			email_domain: ['example.com'],
			id: ['user-1'],
			company: ['acme'],
			regions: ['EU', 'US'],
			team: [],
		});
	});

	it('drops malformed stored entries', () => {
		expect(
			parseStoredMemberUserAttributes({
				'Bad-Name': { synced: { values: ['x'], syncedAt: 'now' } },
				region: { synced: { values: 'EU', syncedAt: 'now' } },
				team: { override: { values: [' data ', '', 3], updatedAt: 'now' } },
			}),
		).toEqual({ team: { override: { values: ['data', '3'], updatedAt: 'now' } } });
	});

	it.each([
		{ path: 'company', expected: ['acme'] },
		{ path: 'address.country', expected: ['FR'] },
		{ path: 'groups', expected: ['a', 'b'] },
		{ path: 'employee_number', expected: ['42'] },
		{ path: 'empty', expected: [] },
		{ path: 'missing', expected: null },
		{ path: 'address.city', expected: null },
	])('reads the $path claim', ({ path, expected }) => {
		const claims = {
			company: 'acme',
			address: { country: 'FR' },
			groups: ['a', 'b', 'a'],
			employee_number: 42,
			empty: '',
		};
		expect(readUserAttributeClaim(claims, path)).toEqual(expected);
	});
});
