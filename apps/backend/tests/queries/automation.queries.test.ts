import '../../src/env';

import { afterAll, beforeAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import s from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	automationHasAdminModeHistory,
	countAutomationsByMcpServer,
	getAutomationById,
	listProjectAutomations,
	markAutomationRunRead,
	transferProjectAutomationsOfUser,
	userHasAdminModeAutomationHistory,
} from '../../src/queries/automation.queries';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const PROJECT_ID = 'automation-transfer-project';
const OTHER_PROJECT_ID = 'automation-transfer-other-project';
const LEAVER_ID = 'automation-transfer-leaver';
const RECIPIENT_ID = 'automation-transfer-recipient';
const COLLEAGUE_ID = 'automation-transfer-colleague';

describe('admin-mode automation history', () => {
	const projectId = 'automation-admin-history-project';
	const ownerId = 'automation-admin-history-owner';
	const regularOwnerId = 'automation-regular-history-owner';

	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: ownerId, name: 'Admin history owner', email: 'admin-history@example.com' },
			{ id: regularOwnerId, name: 'Regular history owner', email: 'regular-history@example.com' },
		]);
		await db
			.insert(s.project)
			.values({ id: projectId, name: 'Project', type: 'local', path: '/tmp/automation-admin-history' });
		await db.insert(s.automation).values([
			{ id: 'currently-admin', projectId, userId: ownerId, title: 'Current', prompt: 'Run', adminMode: true },
			{ id: 'historically-admin', projectId, userId: ownerId, title: 'Historical', prompt: 'Run' },
			{ id: 'always-regular', projectId, userId: regularOwnerId, title: 'Regular', prompt: 'Run' },
		]);
		await db
			.insert(s.automationRun)
			.values({ id: 'historically-admin-run', automationId: 'historically-admin', adminMode: true });
	});

	afterAll(async () => {
		await db.delete(s.project).execute();
		await db.delete(s.user).execute();
	});

	it.each([
		{ automationId: 'currently-admin', expected: true },
		{ automationId: 'historically-admin', expected: true },
		{ automationId: 'always-regular', expected: false },
	])('reports admin-mode history for $automationId', async ({ automationId, expected }) => {
		await expect(automationHasAdminModeHistory(automationId)).resolves.toBe(expected);
	});

	it('reports whether any automation owned by a user has admin-mode history', async () => {
		await expect(userHasAdminModeAutomationHistory(projectId, ownerId)).resolves.toBe(true);
		await expect(userHasAdminModeAutomationHistory(projectId, regularOwnerId)).resolves.toBe(false);
	});
});

describe('transferProjectAutomationsOfUser', () => {
	beforeAll(async () => {
		await db.insert(s.user).values([
			{ id: LEAVER_ID, name: 'Leaver', email: 'leaver@example.com' },
			{ id: RECIPIENT_ID, name: 'Recipient', email: 'recipient@example.com' },
			{ id: COLLEAGUE_ID, name: 'Colleague', email: 'colleague@example.com' },
		]);
		await db.insert(s.project).values([
			{ id: PROJECT_ID, name: 'Project', type: 'local', path: '/tmp/automation-transfer' },
			{ id: OTHER_PROJECT_ID, name: 'Other project', type: 'local', path: '/tmp/automation-transfer-other' },
		]);
		await db.insert(s.automation).values([
			{ id: 'leaver-automation', projectId: PROJECT_ID, userId: LEAVER_ID, title: 'Mine', prompt: 'Run' },
			{ id: 'colleague-automation', projectId: PROJECT_ID, userId: COLLEAGUE_ID, title: 'Theirs', prompt: 'Run' },
			{
				id: 'elsewhere-automation',
				projectId: OTHER_PROJECT_ID,
				userId: LEAVER_ID,
				title: 'Mine',
				prompt: 'Run',
			},
		]);
		await db.insert(s.chat).values([
			{ id: 'leaver-run-chat', projectId: PROJECT_ID, userId: LEAVER_ID },
			{ id: 'leaver-own-chat', projectId: PROJECT_ID, userId: LEAVER_ID },
		]);
		await db.insert(s.automationRun).values({ automationId: 'leaver-automation', chatId: 'leaver-run-chat' });
		await db.insert(s.story).values([
			{ id: 'run-story', chatId: 'leaver-run-chat', slug: 'run', title: 'Run' },
			{ id: 'own-story', chatId: 'leaver-own-chat', slug: 'own', title: 'Own' },
		]);
		await db.insert(s.sharedStory).values(
			['run-story', 'own-story'].map((storyId) => ({
				storyId,
				projectId: PROJECT_ID,
				userId: LEAVER_ID,
				rowSecurityBypass: 'approved' as const,
			})),
		);
	});

	afterAll(async () => {
		await db.delete(s.project).execute();
		await db.delete(s.user).execute();
	});

	it("hands the member's automations in the project and their run chats to the new owner", async () => {
		await expect(transferProjectAutomationsOfUser(PROJECT_ID, LEAVER_ID, RECIPIENT_ID)).resolves.toEqual({
			count: 1,
			resetStoryIds: ['run-story'],
		});

		const owners = await db.select({ id: s.automation.id, userId: s.automation.userId }).from(s.automation);
		expect(Object.fromEntries(owners.map((row) => [row.id, row.userId]))).toEqual({
			'leaver-automation': RECIPIENT_ID,
			'colleague-automation': COLLEAGUE_ID,
			'elsewhere-automation': LEAVER_ID,
		});
		const chats = await db.select({ id: s.chat.id, userId: s.chat.userId }).from(s.chat);
		expect(Object.fromEntries(chats.map((row) => [row.id, row.userId]))).toEqual({
			'leaver-run-chat': RECIPIENT_ID,
			'leaver-own-chat': LEAVER_ID,
		});
		const shares = await db
			.select({ storyId: s.sharedStory.storyId, rowSecurityBypass: s.sharedStory.rowSecurityBypass })
			.from(s.sharedStory);
		expect(Object.fromEntries(shares.map((row) => [row.storyId, row.rowSecurityBypass]))).toEqual({
			'run-story': null,
			'own-story': 'approved',
		});
	});
});

describe('markAutomationRunRead', () => {
	const projectId = 'automation-read-project';
	const userId = 'automation-read-user';
	const runId = 'automation-read-run';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: userId, name: 'Reader', email: 'reader@example.com' });
		await db
			.insert(s.project)
			.values({ id: projectId, name: 'Project', type: 'local', path: '/tmp/automation-read' });
		await db
			.insert(s.automation)
			.values({ id: 'read-automation', projectId, userId, title: 'Digest', prompt: 'Run' });
		await db.insert(s.automationRun).values({ id: runId, automationId: 'read-automation' });
	});

	afterAll(async () => {
		await db.delete(s.project).execute();
		await db.delete(s.user).execute();
	});

	it.each([
		{ read: true, isRead: true },
		{ read: false, isRead: false },
	])('sets the run read state to $isRead when read is $read', async ({ read, isRead }) => {
		await expect(markAutomationRunRead(projectId, userId, runId, read)).resolves.toBe(true);

		const [run] = await db.select({ readAt: s.automationRun.readAt }).from(s.automationRun);
		expect(Boolean(run.readAt)).toBe(isRead);
	});
});

describe('automation paused is whether it is on', () => {
	const projectId = 'automation-paused-project';
	const userId = 'automation-paused-user';

	beforeAll(async () => {
		await db.insert(s.user).values({ id: userId, name: 'Owner', email: 'owner@example.com' });
		await db
			.insert(s.project)
			.values({ id: projectId, name: 'Project', type: 'local', path: '/tmp/automation-paused' });
		await db.insert(s.scheduledJob).values({
			id: 'paused-automation-job',
			name: 'automation.run',
			cron: '0 9 * * *',
			uniqueKey: 'automation:paused-automation',
			runAt: new Date('2026-09-28T09:00:00.000Z'),
			status: 'pending',
		});
		await db.insert(s.automation).values({
			id: 'paused-automation',
			projectId,
			userId,
			title: 'Digest',
			prompt: 'Run',
			paused: true,
			scheduledJobId: 'paused-automation-job',
		});
	});

	afterAll(async () => {
		await db.delete(s.project).execute();
		await db.delete(s.user).execute();
		await db.delete(s.scheduledJob).execute();
	});

	it('stays off when its schedule was put back to pending after a pause during a run', async () => {
		await expect(getAutomationById('paused-automation')).resolves.toMatchObject({ enabled: false, paused: true });
		await expect(listProjectAutomations(projectId)).resolves.toEqual([expect.objectContaining({ enabled: false })]);
	});
});

describe('countAutomationsByMcpServer', () => {
	it("counts the user's automations that name a server, not those left on every server", async () => {
		await db.insert(s.user).values([
			{ id: LEAVER_ID, name: 'Owner', email: 'mcp-owner@example.com' },
			{ id: COLLEAGUE_ID, name: 'Colleague', email: 'mcp-colleague@example.com' },
		]);
		await db.insert(s.project).values({ id: PROJECT_ID, name: 'Project', type: 'local', path: '/tmp/mcp-count' });
		const automation = { projectId: PROJECT_ID, userId: LEAVER_ID, title: 'Report', prompt: 'Run' };
		await db.insert(s.automation).values([
			{ ...automation, mcpServers: ['linear', 'notion'] },
			{ ...automation, mcpServers: ['linear', 'linear'] },
			{ ...automation, mcpServers: null },
			{ ...automation, mcpServers: ['notion'], mcpEnabled: false },
			{ ...automation, mcpServers: ['notion'], userId: COLLEAGUE_ID },
		]);
		onTestFinished(async () => {
			await db.delete(s.project).execute();
			await db.delete(s.user).execute();
		});

		await expect(countAutomationsByMcpServer(PROJECT_ID, LEAVER_ID)).resolves.toEqual(
			new Map([
				['linear', 2],
				['notion', 1],
			]),
		);
	});
});
