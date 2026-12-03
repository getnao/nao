import { eq, inArray } from 'drizzle-orm';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('../../src/env', () => ({
	env: {
		BETTER_AUTH_URL: 'http://localhost:5005/',
		DB_QUERY_LOGGING: false,
		NAO_DEFAULT_NUMBER_LOCALE: undefined as string | undefined,
	},
	isCloud: true,
}));

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDb } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDb() };
});

import { db } from '../../src/db/db';
import { organization, project } from '../../src/db/sqlite-schema';
import { env } from '../../src/env';
import { getDisplaySettings, renameProject, updateDisplaySettings } from '../../src/queries/project.queries';

const ORGANIZATION_A_ID = 'project-rename-org-a';
const ORGANIZATION_B_ID = 'project-rename-org-b';
const PROJECT_ID = 'project-rename-project';
const SIBLING_PROJECT_ID = 'project-rename-sibling';
const OTHER_ORG_PROJECT_ID = 'project-rename-other-org';
const PROJECT_IDS = [PROJECT_ID, SIBLING_PROJECT_ID, OTHER_ORG_PROJECT_ID];

describe('renameProject', () => {
	beforeEach(async () => {
		await cleanup();
		await db.insert(organization).values([
			{ id: ORGANIZATION_A_ID, name: 'Organization A', slug: 'project-rename-org-a' },
			{ id: ORGANIZATION_B_ID, name: 'Organization B', slug: 'project-rename-org-b' },
		]);
		await db.insert(project).values([
			{ id: PROJECT_ID, orgId: ORGANIZATION_A_ID, name: "Ada's project", type: 'local', path: '/tmp/rename-a' },
			{ id: SIBLING_PROJECT_ID, orgId: ORGANIZATION_A_ID, name: 'Finance', type: 'local', path: '/tmp/rename-b' },
			{
				id: OTHER_ORG_PROJECT_ID,
				orgId: ORGANIZATION_B_ID,
				name: 'Marketing',
				type: 'local',
				path: '/tmp/rename-c',
			},
		]);
	});

	afterEach(cleanup);

	it('renames the project to an unused name', async () => {
		await expect(renameProject(PROJECT_ID, ORGANIZATION_A_ID, 'Revenue')).resolves.toBe(true);

		expect(await getProjectName(PROJECT_ID)).toBe('Revenue');
	});

	it('leaves the project untouched when another project of the organization uses the name', async () => {
		await expect(renameProject(PROJECT_ID, ORGANIZATION_A_ID, 'Finance')).resolves.toBe(false);

		expect(await getProjectName(PROJECT_ID)).toBe("Ada's project");
	});

	it('allows a name used by a project of another organization', async () => {
		await expect(renameProject(PROJECT_ID, ORGANIZATION_A_ID, 'Marketing')).resolves.toBe(true);

		expect(await getProjectName(PROJECT_ID)).toBe('Marketing');
	});

	it('allows keeping the current name', async () => {
		await expect(renameProject(PROJECT_ID, ORGANIZATION_A_ID, "Ada's project")).resolves.toBe(true);
	});
});

async function getProjectName(projectId: string) {
	const [row] = await db.select({ name: project.name }).from(project).where(eq(project.id, projectId));
	return row?.name;
}

async function cleanup() {
	await db.delete(project).where(inArray(project.id, PROJECT_IDS));
	await db.delete(organization).where(inArray(organization.id, [ORGANIZATION_A_ID, ORGANIZATION_B_ID]));
}

describe('display settings', () => {
	const DISPLAY_PROJECT_ID = 'project-display-settings';

	beforeEach(async () => {
		await db.insert(project).values({
			id: DISPLAY_PROJECT_ID,
			name: 'Display',
			type: 'local',
			path: '/tmp/display-settings',
		});
	});

	afterEach(async () => {
		env.NAO_DEFAULT_NUMBER_LOCALE = undefined;
		await db.delete(project).where(eq(project.id, DISPLAY_PROJECT_ID));
	});

	it.each([
		{ instanceDefault: undefined, expected: 'en-US' },
		{ instanceDefault: 'fr-FR', expected: 'fr-FR' },
	])('resolves the number locale to $expected when the instance default is $instanceDefault', async (testCase) => {
		env.NAO_DEFAULT_NUMBER_LOCALE = testCase.instanceDefault;

		const settings = await getDisplaySettings(DISPLAY_PROJECT_ID);

		expect(settings.numberFormat).toEqual({ locale: testCase.expected });
	});

	it('prefers the project number locale over the instance default', async () => {
		env.NAO_DEFAULT_NUMBER_LOCALE = 'fr-FR';
		await updateDisplaySettings(DISPLAY_PROJECT_ID, { numberFormat: { locale: 'de-DE' } });

		const settings = await getDisplaySettings(DISPLAY_PROJECT_ID);

		expect(settings.numberFormat).toEqual({ locale: 'de-DE' });
	});

	it('keeps following the instance default after an unrelated display setting is saved', async () => {
		await updateDisplaySettings(DISPLAY_PROJECT_ID, { dateFormat: { preset: 'iso' } });
		env.NAO_DEFAULT_NUMBER_LOCALE = 'fr-FR';

		const settings = await getDisplaySettings(DISPLAY_PROJECT_ID);

		expect(settings.numberFormat).toEqual({ locale: 'fr-FR' });
	});

	it('keeps the date format when only the number format changes, and the reverse', async () => {
		await updateDisplaySettings(DISPLAY_PROJECT_ID, { dateFormat: { preset: 'iso' } });
		await updateDisplaySettings(DISPLAY_PROJECT_ID, { numberFormat: { locale: 'fr-FR' } });
		expect(await getDisplaySettings(DISPLAY_PROJECT_ID)).toEqual({
			dateFormat: { preset: 'iso' },
			numberFormat: { locale: 'fr-FR' },
		});

		await updateDisplaySettings(DISPLAY_PROJECT_ID, { dateFormat: { preset: 'american' } });
		expect(await getDisplaySettings(DISPLAY_PROJECT_ID)).toEqual({
			dateFormat: { preset: 'american' },
			numberFormat: { locale: 'fr-FR' },
		});
	});
});
