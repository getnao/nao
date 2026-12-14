import '../../src/env';

import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	deleteSlackInstallationIfCurrent,
	getSlackInstallationByProjectId,
	upsertSlackInstallation,
} from '../../src/queries/project-slack-installation.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

const PROJECT_ID = 'slack-installation-project';
const TEAM_ID = 'T123';

describe('project Slack installations', () => {
	beforeAll(async () => {
		await db
			.insert(s.user)
			.values({ id: 'slack-installation-user', name: 'User', email: 'slack-installation@example.com' });
		await db
			.insert(s.project)
			.values({ id: PROJECT_ID, name: 'Slack project', type: 'local', path: '/tmp/slack-installation' });
	});

	afterAll(() => {
		db.$client.close();
	});

	it('does not let cleanup for a deleted installation remove its replacement', async () => {
		const first = await upsertSlackInstallation(installation());
		await deleteSlackInstallationIfCurrent(PROJECT_ID, TEAM_ID, first.installationId);
		const replacement = await upsertSlackInstallation(installation());

		await expect(deleteSlackInstallationIfCurrent(PROJECT_ID, TEAM_ID, first.installationId)).resolves.toBe(false);
		await expect(getSlackInstallationByProjectId(PROJECT_ID)).resolves.toMatchObject({
			installationId: replacement.installationId,
		});
		expect(replacement.installationId).not.toBe(first.installationId);
	});
});

function installation() {
	return {
		projectId: PROJECT_ID,
		teamId: TEAM_ID,
		teamName: 'Test workspace',
		enterpriseId: null,
		botUserId: 'B123',
		encryptedBotToken: 'xoxb-token',
		scopes: 'chat:write',
		installedByUserId: 'slack-installation-user',
	};
}
