import { afterAll, beforeEach, describe, expect, it } from 'vitest';

import { createInMemoryDbWithInlineTransactions } from './in-memory-db';

const db = createInMemoryDbWithInlineTransactions();
db.$client.exec('CREATE TABLE note (text TEXT NOT NULL)');

describe('createInMemoryDbWithInlineTransactions', () => {
	beforeEach(() => {
		db.$client.exec('DELETE FROM note');
	});

	afterAll(() => {
		db.$client.close();
	});

	it('commits a synchronous callback', () => {
		db.transaction(() => {
			addNote('saved');
		});

		expect(storedNotes()).toEqual(['saved']);
		expect(db.$client.inTransaction).toBe(false);
	});

	it('rolls back a synchronous callback that throws', () => {
		const transaction = () => {
			db.transaction(() => {
				addNote('undone');
				throw new Error('failed');
			});
		};

		expect(transaction).toThrow('failed');
		expect(storedNotes()).toEqual([]);
	});

	it("keeps the writes of an async callback that rejects, as Bun's driver commits it at its first await", async () => {
		const transaction = db.transaction(async () => {
			addNote('before await');
			await Promise.resolve();
			addNote('after await');
			throw new Error('failed');
		});

		await expect(transaction).rejects.toThrow('failed');
		expect(storedNotes()).toEqual(['before await', 'after await']);
		expect(db.$client.inTransaction).toBe(false);
	});
});

function addNote(text: string) {
	db.$client.prepare('INSERT INTO note (text) VALUES (?)').run(text);
}

function storedNotes() {
	return db.$client.prepare('SELECT text FROM note ORDER BY rowid').pluck().all();
}
