const integrationIds = ['slack', 'teams', 'telegram', 'whatsapp', 'mattermost', 'discord'] as const;
export type IntegrationId = (typeof integrationIds)[number];

const mcpEndpointSections = ['setup', 'tools', 'connect', 'activity'] as const;
export type McpEndpointSection = (typeof mcpEndpointSections)[number];

const userGroupsPageTabs = ['users', 'groups', 'attributes', 'security'] as const;
export type UserGroupsPageTab = (typeof userGroupsPageTabs)[number];

export function isIntegrationId(value: unknown): value is IntegrationId {
	return isOneOf(integrationIds, value);
}

export function isMcpEndpointSection(value: unknown): value is McpEndpointSection {
	return isOneOf(mcpEndpointSections, value);
}

export function resolveUserGroupsPageTab(value: unknown): UserGroupsPageTab {
	return isOneOf(userGroupsPageTabs, value) ? value : 'users';
}

function isOneOf<Value extends string>(values: readonly Value[], value: unknown): value is Value {
	return values.some((candidate) => candidate === value);
}
