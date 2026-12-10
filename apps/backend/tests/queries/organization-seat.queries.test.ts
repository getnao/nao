import '../../src/env';

import { beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { countSeatUsageByOrganization } from '../../src/queries/organization-seat.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'seat-usage-org';
const OTHER_ORG_ID = 'seat-usage-other-org';
const PROJECT_ID = 'seat-usage-project';
const USERS = ['admin', 'member', 'project-only', 'viewer', 'deselected', 'deselected-admin', 'outsider'] as const;

describe('countSeatUsageByOrganization', () => {
	beforeAll(async () => {
		await db.insert(s.user).values(USERS.map((id) => ({ id, name: id, email: `${id}@example.com` })));
		await db.insert(s.organization).values([
			{ id: ORG_ID, name: 'Seat Usage', slug: ORG_ID },
			{ id: OTHER_ORG_ID, name: 'Other', slug: OTHER_ORG_ID },
		]);
		await db
			.insert(s.project)
			.values({ id: PROJECT_ID, orgId: ORG_ID, name: 'Project', type: 'local', path: '/tmp/seat-usage' });
		await db.insert(s.orgMember).values([
			{ orgId: ORG_ID, userId: 'admin', role: 'admin' },
			{ orgId: ORG_ID, userId: 'member', role: 'user' },
			{ orgId: ORG_ID, userId: 'viewer', role: 'viewer' },
			{ orgId: ORG_ID, userId: 'deselected', role: 'user' },
			{ orgId: ORG_ID, userId: 'deselected-admin', role: 'admin' },
			{ orgId: OTHER_ORG_ID, userId: 'outsider', role: 'admin' },
		]);
		await db.insert(s.projectMember).values([
			{ projectId: PROJECT_ID, userId: 'member', role: 'user' },
			{ projectId: PROJECT_ID, userId: 'project-only', role: 'user' },
			{ projectId: PROJECT_ID, userId: 'viewer', role: 'viewer' },
		]);
		await db.insert(s.organizationSeatState).values([
			{ orgId: ORG_ID, userId: 'deselected', selectionExplicit: true, selectedAt: null },
			{ orgId: ORG_ID, userId: 'deselected-admin', selectionExplicit: true, selectedAt: null },
			{ orgId: ORG_ID, userId: 'member', selectionExplicit: true, selectedAt: new Date() },
		]);
	});

	it('counts each non-viewer once and only non-admins an admin took a seat from as deselected', async () => {
		const usage = await countSeatUsageByOrganization();

		expect(usage.get(ORG_ID)).toEqual({ seatUserCount: 5, deselectedUserCount: 1 });
		expect(usage.get(OTHER_ORG_ID)).toEqual({ seatUserCount: 1, deselectedUserCount: 0 });
	});

	it.each([
		{ orgIds: [OTHER_ORG_ID], expected: [OTHER_ORG_ID] },
		{ orgIds: [], expected: [] },
	])('only counts the organizations asked for: $orgIds', async ({ orgIds, expected }) => {
		expect([...(await countSeatUsageByOrganization(orgIds)).keys()]).toEqual(expected);
	});
});
