import '../../src/env';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { listProjectWarehouseCredentialsByIdentity } from '../../src/queries/project-warehouse-credentials.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

describe('listProjectWarehouseCredentialsByIdentity', () => {
	beforeAll(async () => {
		await db.insert(s.organization).values([
			{ id: 'org-a', name: 'Organization A', slug: 'org-a' },
			{ id: 'org-b', name: 'Organization B', slug: 'org-b' },
		]);
		await db.insert(s.project).values([
			{
				id: 'project-a',
				orgId: 'org-a',
				name: 'Project A',
				type: 'local',
				path: '/tmp/project-a',
			},
			{
				id: 'project-b',
				orgId: 'org-b',
				name: 'Project B',
				type: 'local',
				path: '/tmp/project-b',
			},
		]);
		await db.insert(s.projectWarehouseCredentials).values([
			{
				projectId: 'project-a',
				connectionName: 'primary',
				provider: 'postgres',
				encryptedCredentials: 'warehouse-a',
			},
			{
				projectId: 'project-a',
				connectionName: 'analytics',
				provider: 'snowflake',
				encryptedCredentials: 'warehouse-a-analytics',
			},
			{
				projectId: 'project-b',
				connectionName: 'primary',
				provider: 'postgres',
				encryptedCredentials: 'warehouse-b',
			},
		]);
	});

	afterAll(() => {
		db.$client.close();
	});

	it('returns credentials only when both project and organization identity match', async () => {
		await expect(listProjectWarehouseCredentialsByIdentity('project-a', 'org-a')).resolves.toMatchObject([
			{ connectionName: 'analytics', encryptedCredentials: 'warehouse-a-analytics' },
			{ connectionName: 'primary', encryptedCredentials: 'warehouse-a' },
		]);

		await expect(listProjectWarehouseCredentialsByIdentity('project-a', 'org-b')).resolves.toEqual([]);
		await expect(listProjectWarehouseCredentialsByIdentity('project-b', 'org-a')).resolves.toEqual([]);
	});
});
