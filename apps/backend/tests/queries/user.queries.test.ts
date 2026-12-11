import '../../src/env';

import { describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { createUser } from '../../src/queries/user.queries';
import { failInsertsInto } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

describe('createUser', () => {
	it('creates no user when saving the account fails', async () => {
		onTestFinished(failInsertsInto(db, 'account'));

		await expect(
			createUser(
				{ id: 'new-user', name: 'New', email: 'new@example.com' },
				{ id: 'new-account', userId: 'new-user', accountId: 'new-user', providerId: 'credential' },
			),
		).rejects.toThrow('disk full');

		expect(await db.select().from(s.user)).toEqual([]);
	});
});
