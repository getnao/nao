import { describe, expect, it } from 'vitest';

import { isIntegrationId, isMcpEndpointSection, resolveUserGroupsPageTab } from '@/lib/settings-search-params';

describe('settings search params', () => {
	it.each([
		['slack', true],
		['discord', true],
		['nao-mcp', false],
		[undefined, false],
	])('isIntegrationId(%s) is %s', (value, expected) => {
		expect(isIntegrationId(value)).toBe(expected);
	});

	it.each([
		['setup', true],
		['activity', true],
		['billing', false],
		[42, false],
	])('isMcpEndpointSection(%s) is %s', (value, expected) => {
		expect(isMcpEndpointSection(value)).toBe(expected);
	});

	it.each([
		[undefined, 'users'],
		['invalid', 'users'],
		['groups', 'groups'],
		['security', 'security'],
	])('resolveUserGroupsPageTab(%s) is %s', (value, expected) => {
		expect(resolveUserGroupsPageTab(value)).toBe(expected);
	});
});
