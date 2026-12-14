import '../../src/env';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { getFolderViewer } from '../../src/services/story-folder-viewer.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'folder-viewer-project';
const ADMIN_ID = 'folder-viewer-admin';
const SALES_GROUP_ID = 'folder-viewer-sales';
const FINANCE_GROUP_ID = 'folder-viewer-finance';

describe('getFolderViewer', () => {
	beforeAll(async () => {
		await db.insert(s.user).values({ id: ADMIN_ID, name: ADMIN_ID, email: `${ADMIN_ID}@example.com` });
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Folder viewer', type: 'local', path: '/tmp/fv' });
		await db.insert(s.projectMember).values({ projectId: PROJECT_ID, userId: ADMIN_ID, role: 'admin' });
		await db.insert(s.userGroup).values([
			{ id: SALES_GROUP_ID, projectId: PROJECT_ID, name: 'Sales' },
			{ id: FINANCE_GROUP_ID, projectId: PROJECT_ID, name: 'Finance' },
		]);
		await db.insert(s.userGroupMember).values({ groupId: FINANCE_GROUP_ID, userId: ADMIN_ID });
	});

	afterAll(() => {
		db.$client.close();
	});

	it('sees an impersonating admin as a regular member of the impersonated groups only', async () => {
		await db
			.insert(s.userGroupImpersonation)
			.values({ projectId: PROJECT_ID, userId: ADMIN_ID, groupIds: [SALES_GROUP_ID] });

		expect(await getFolderViewer(PROJECT_ID, ADMIN_ID)).toEqual({
			userId: ADMIN_ID,
			isAdmin: false,
			isViewer: false,
			groupIds: new Set([SALES_GROUP_ID]),
		});
	});
});
