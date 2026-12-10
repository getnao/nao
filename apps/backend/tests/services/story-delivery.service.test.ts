import '../../src/env';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { listStoryDeliveryRecipients } from '../../src/services/story-delivery.service';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const ORG_ID = 'delivery-org';
const OTHER_ORG_ID = 'delivery-other-org';
const PROJECT_ID = 'delivery-project';
const OWNER_ID = 'delivery-owner';
const ORG_COLLEAGUE_ID = 'delivery-org-colleague';
const PROJECT_MEMBER_ID = 'delivery-project-member';
const OUTSIDER_ID = 'delivery-outsider';
const STORY_ID = 'delivery-story';

describe('story delivery recipients', () => {
	beforeAll(seed);

	afterAll(() => {
		db.$client.close();
	});

	it('lists the organization members who reach the project without a project membership', async () => {
		const recipients = await listStoryDeliveryRecipients(STORY_ID, OWNER_ID);

		expect(recipients.map((recipient) => recipient.id).sort()).toEqual(
			[ORG_COLLEAGUE_ID, OWNER_ID, PROJECT_MEMBER_ID].sort(),
		);
	});
});

async function seed() {
	await db.insert(s.user).values(
		[OWNER_ID, ORG_COLLEAGUE_ID, PROJECT_MEMBER_ID, OUTSIDER_ID].map((id) => ({
			id,
			name: id,
			email: `${id}@example.com`,
		})),
	);
	await db.insert(s.organization).values([
		{ id: ORG_ID, name: 'Delivery Org', slug: ORG_ID },
		{ id: OTHER_ORG_ID, name: 'Other Org', slug: OTHER_ORG_ID },
	]);
	await db
		.insert(s.project)
		.values({ id: PROJECT_ID, orgId: ORG_ID, name: 'Delivery', type: 'local', path: '/tmp/d' });
	await db.insert(s.orgMember).values([
		{ orgId: ORG_ID, userId: OWNER_ID, role: 'admin' },
		{ orgId: ORG_ID, userId: ORG_COLLEAGUE_ID, role: 'user' },
		{ orgId: OTHER_ORG_ID, userId: OUTSIDER_ID, role: 'user' },
	]);
	await db.insert(s.projectMember).values({ projectId: PROJECT_ID, userId: PROJECT_MEMBER_ID, role: 'user' });
	await db.insert(s.story).values({
		id: STORY_ID,
		slug: STORY_ID,
		projectId: PROJECT_ID,
		userId: OWNER_ID,
		title: 'Weekly revenue',
	});
}
