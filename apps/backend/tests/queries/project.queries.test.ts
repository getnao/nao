import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	getDefaultModelSettings,
	resetPinnedChatModels,
	updateDefaultModelSettings,
} from '../../src/queries/project.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_ID = 'project-default-models';
const opus = { provider: 'anthropic' as const, modelId: 'claude-opus' };

describe('default model settings', () => {
	beforeAll(async () => {
		await db.insert(s.project).values({
			id: PROJECT_ID,
			name: 'Default Models Project',
			type: 'local',
			path: '/tmp/project-default-models',
			defaultModels: { mode: 'single', chat: opus },
		});
	});

	afterAll(() => db.$client.close());

	it('records a reset of the picked models without touching the defaults', async () => {
		const settings = await resetPinnedChatModels(PROJECT_ID);

		expect(settings.pinsResetAt).toEqual(expect.any(String));
		expect(await getDefaultModelSettings(PROJECT_ID)).toEqual({
			mode: 'single',
			chat: opus,
			pinsResetAt: settings.pinsResetAt,
		});
	});

	it('keeps the last reset when an admin changes the defaults', async () => {
		const { pinsResetAt } = await resetPinnedChatModels(PROJECT_ID);

		await updateDefaultModelSettings(PROJECT_ID, { mode: 'perCategory' });

		expect(await getDefaultModelSettings(PROJECT_ID)).toEqual({ mode: 'perCategory', pinsResetAt });
	});
});
