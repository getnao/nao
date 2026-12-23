import type { McpAccess } from '@nao/shared';
import { describe, expect, it, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
	groupAccess: { mode: 'restricted', grants: [{ kind: 'server', server: 'linear' }] } as McpAccess,
	getServersStatus: vi.fn(),
}));

vi.mock('../../src/auth', () => ({ getAuth: vi.fn() }));
vi.mock('../../src/queries/project.queries', () => ({
	getProjectByUserId: vi.fn(async () => ({ id: 'project-id', orgId: 'org-id', name: 'Project', path: null })),
	getUserRoleInProject: vi.fn(async () => 'admin'),
}));
vi.mock('../../src/queries/automation.queries', () => ({
	countAutomationsByMcpServer: async () => new Map([['linear', 1]]),
}));
vi.mock('../../src/queries/mcp-oauth.queries', () => ({
	countMcpConnectedUsers: async () => new Map([['notion', 2]]),
}));
vi.mock('../../src/services/mcp', () => ({ mcpService: { getServersStatus: mocks.getServersStatus } }));
vi.mock('../../src/services/user-group-availability.service', () => ({
	resolveAvailableUserGroupAccess: async () => ({ mcpAccess: mocks.groupAccess }),
}));

import { mcpRoutes } from '../../src/trpc/mcp.routes';
import { createTestCaller } from '../helpers/trpc-caller';

describe('mcp.getServers', () => {
	it('shows an admin every server, and tells which ones their own groups let nao use', async () => {
		mocks.getServersStatus.mockResolvedValue([{ name: 'linear' }, { name: 'notion' }]);

		await expect(createTestCaller(mcpRoutes).getServers()).resolves.toEqual([
			{ name: 'linear', usable: true, connectedUserCount: 0, automationCount: 1 },
			{ name: 'notion', usable: false, connectedUserCount: 2, automationCount: 0 },
		]);
	});
});
