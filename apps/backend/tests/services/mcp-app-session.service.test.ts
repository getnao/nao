import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	createMcpAppEntryCode,
	exchangeMcpAppEntryCode,
	MCP_APP_CODE_TTL_MS,
	resolveMcpAppSession,
} from '../../src/services/mcp-app-session.service';

const getUserRoleInProject = vi.hoisted(() => vi.fn());
const getMcpEndpointSettings = vi.hoisted(() => vi.fn());

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});
vi.mock('../../src/queries/project.queries', () => ({ getUserRoleInProject }));
vi.mock('../../src/queries/mcp-endpoint.queries', () => ({ getMcpEndpointSettings }));

const USER_ID = 'app-user';
const PROJECT_ID = 'app-project';

describe('MCP app session', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: USER_ID, name: 'App User', email: 'app-user@example.com' });
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'App Project', type: 'local', path: '/tmp/app' });
	});

	beforeEach(() => {
		vi.useRealTimers();
		getUserRoleInProject.mockResolvedValue('user');
		getMcpEndpointSettings.mockResolvedValue({ enabled: true });
	});

	it('swaps a code for a token that resolves to the project it was opened for', async () => {
		const session = await exchangeMcpAppEntryCode(await createMcpAppEntryCode(USER_ID, PROJECT_ID));

		const resolved = await resolveMcpAppSession(`Bearer ${session?.token}`);

		expect(session).toMatchObject({ projectId: PROJECT_ID });
		expect(resolved).toMatchObject({ user: { id: USER_ID }, projectId: PROJECT_ID });
	});

	it('accepts a code only once', async () => {
		const code = await createMcpAppEntryCode(USER_ID, PROJECT_ID);

		const [first, second] = await Promise.all([exchangeMcpAppEntryCode(code), exchangeMcpAppEntryCode(code)]);

		expect([first, second].filter(Boolean)).toHaveLength(1);
	});

	it('refuses a code once it has expired', async () => {
		vi.useFakeTimers({ toFake: ['Date'] });
		const code = await createMcpAppEntryCode(USER_ID, PROJECT_ID);
		vi.setSystemTime(Date.now() + MCP_APP_CODE_TTL_MS + 1);

		expect(await exchangeMcpAppEntryCode(code)).toBeNull();
	});

	it.each([
		['the user left the project', () => getUserRoleInProject.mockResolvedValue(null)],
		['MCP was turned off for the project', () => getMcpEndpointSettings.mockResolvedValue({ enabled: false })],
	])('stops resolving a token once %s', async (_reason, revokeAccess) => {
		const session = await exchangeMcpAppEntryCode(await createMcpAppEntryCode(USER_ID, PROJECT_ID));
		const authorization = `Bearer ${session?.token}`;
		expect(await resolveMcpAppSession(authorization)).not.toBeNull();
		revokeAccess();

		expect(await resolveMcpAppSession(authorization)).toBeNull();
	});

	it.each([null, 'Bearer nao_api_key', 'Bearer naoapp_unknown'])('ignores the header %s', async (authorization) => {
		expect(await resolveMcpAppSession(authorization)).toBeNull();
	});
});
