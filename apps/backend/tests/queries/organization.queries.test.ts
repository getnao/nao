import '../../src/env';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { initializeDefaultOrganizationForFirstUser } from '../../src/queries/organization.queries';
import { failInsertsInto } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../src/services/multi-project.service', () => ({
	getActiveProjectPaths: async () => ['/tmp/first-project'],
}));

describe('initializeDefaultOrganizationForFirstUser', () => {
	it('creates no organization when creating the first project fails', async () => {
		await db.insert(s.user).values({ id: 'first-user', name: 'First', email: 'first@example.com' });
		onTestFinished(failInsertsInto(db, 'project'));

		await expect(initializeDefaultOrganizationForFirstUser('first-user')).rejects.toThrow('disk full');

		expect(await db.select().from(s.organization)).toEqual([]);
		expect(await db.select().from(s.orgMember)).toEqual([]);
	});
});
