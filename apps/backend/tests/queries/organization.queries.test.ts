import '../../src/env';

import { eq, inArray } from 'drizzle-orm';
import { afterAll, describe, expect, it, onTestFinished, vi } from 'vitest';

import s, { type NewOrganization } from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import {
	cancelWorkspaceCleanup,
	cleanupExpiredWorkspaces,
	getWorkspaceCleanupNotice,
	initializeDefaultOrganizationForFirstUser,
} from '../../src/queries/organization.queries';
import { applySlackTransportSettings } from '../../src/queries/project-slack-config.queries';
import { failInsertsInto, failUpdatesOf } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

vi.mock('../../src/services/multi-project.service', () => ({
	getActiveProjectPaths: async () => ['/tmp/first-project'],
}));

afterAll(() => db.$client.close());

describe('initializeDefaultOrganizationForFirstUser', () => {
	it('creates no organization when creating the first project fails', async () => {
		await db.insert(s.user).values({ id: 'first-user', name: 'First', email: 'first@example.com' });
		onTestFinished(failInsertsInto(db, 'project'));

		await expect(initializeDefaultOrganizationForFirstUser('first-user')).rejects.toThrow('disk full');

		expect(await db.select().from(s.organization)).toEqual([]);
		expect(await db.select().from(s.orgMember)).toEqual([]);
	});
});

describe('workspace cleanup notices', () => {
	it('cancels only the named, unexpired notice for an admin of its organization', async () => {
		const userId = 'cleanup-admin';
		const ownOrgId = 'cleanup-own-org';
		const otherOrgId = 'cleanup-other-org';
		const deadlineAt = new Date(Date.now() + 60 * 60 * 1000);
		const updatedAt = new Date(0);
		const org = s.organization;
		onTestFinished(async () => {
			await db.delete(org).where(inArray(org.id, [ownOrgId, otherOrgId]));
			await db.delete(s.user).where(eq(s.user.id, userId));
		});

		await db.insert(s.user).values({ id: userId, name: 'Cleanup Admin', email: 'cleanup@example.com' });
		await db.insert(org).values([
			{
				id: ownOrgId,
				name: 'Own Org',
				slug: ownOrgId,
				cleanupNoticeId: 'own-notice',
				cleanupDeadlineAt: deadlineAt,
				updatedAt,
			},
			{
				id: otherOrgId,
				name: 'Other Org',
				slug: otherOrgId,
				cleanupNoticeId: 'other-notice',
				cleanupDeadlineAt: deadlineAt,
			},
		]);
		await db.insert(s.orgMember).values([
			{ orgId: ownOrgId, userId, role: 'admin' },
			{ orgId: otherOrgId, userId, role: 'user' },
		]);

		expect(await getWorkspaceCleanupNotice('other-notice', userId)).toBeNull();
		expect(await getWorkspaceCleanupNotice('own-notice', userId)).toEqual({
			organizationName: 'Own Org',
			deadlineAt,
			status: 'pending',
		});
		expect(await cancelWorkspaceCleanup('other-notice', userId)).toBe(false);
		expect(await cancelWorkspaceCleanup('own-notice', userId)).toBe(true);
		const [cancelled] = await db.select().from(org).where(eq(org.id, ownOrgId));
		expect(cancelled.cleanupCancelledAt).toBeInstanceOf(Date);
		expect(cancelled.updatedAt).toEqual(updatedAt);
		expect(await getWorkspaceCleanupNotice('own-notice', userId)).toMatchObject({ status: 'cancelled' });
		expect(await cancelWorkspaceCleanup('own-notice', userId)).toBe(true);
		expect(await db.select().from(org).where(eq(org.id, ownOrgId))).toEqual([cancelled]);

		await db
			.update(org)
			.set({ cleanupNoticeId: 'new-notice', cleanupCancelledAt: null })
			.where(eq(org.id, ownOrgId));
		expect(await getWorkspaceCleanupNotice('own-notice', userId)).toBeNull();
		expect(await cancelWorkspaceCleanup('own-notice', userId)).toBe(false);

		await db
			.update(org)
			.set({ cleanupDeadlineAt: new Date(0) })
			.where(eq(org.id, ownOrgId));
		expect(await getWorkspaceCleanupNotice('new-notice', userId)).toMatchObject({ status: 'expired' });
		expect(await cancelWorkspaceCleanup('new-notice', userId)).toBe(false);
		expect(await db.select({ cancelledAt: org.cleanupCancelledAt }).from(org)).toEqual([
			{ cancelledAt: null },
			{ cancelledAt: null },
		]);
	});
});

describe('cleanupExpiredWorkspaces', () => {
	const now = new Date('2027-01-03T12:00:00Z');
	const past = new Date(now.getTime() - 1);
	const future = new Date(now.getTime() + 1);

	it('cleans only expired, uncancelled notices and does not reuse them after reactivation', async () => {
		const { readState, userId } = await seedWorkspaceCleanup({
			due: { cleanupNoticeId: 'due-notice', cleanupDeadlineAt: now },
			cancelled: { cleanupNoticeId: 'cancelled-notice', cleanupDeadlineAt: past, cleanupCancelledAt: past },
			future: { cleanupNoticeId: 'future-notice', cleanupDeadlineAt: future },
			noNotice: { cleanupDeadlineAt: past },
			noDeadline: { cleanupNoticeId: 'no-deadline-notice' },
			inactive: { cleanupNoticeId: 'inactive-notice', cleanupDeadlineAt: past, deactivatedAt: past },
		});
		const before = await readState();

		await cleanupExpiredWorkspaces(now);
		const after = await readState();
		expect(after).toEqual({
			organizations: before.organizations.map((org) =>
				org.id === 'due' ? { ...org, deactivatedAt: now, cleanupNoticeId: null, cleanupDeadlineAt: null } : org,
			),
			projects: before.projects.map((project) =>
				project.orgId === 'due' ? { ...project, envVars: {} } : project,
			),
			secrets: before.secrets.filter((secret) => !secret.projectId.startsWith('due-')),
		});

		await cleanupExpiredWorkspaces(now);
		expect(await readState()).toEqual(after);

		await db.update(s.organization).set({ deactivatedAt: null }).where(eq(s.organization.id, 'due'));
		await db
			.update(s.project)
			.set({ envVars: { EXAMPLE: 'new-value' } })
			.where(eq(s.project.orgId, 'due'));
		await db.insert(s.sandboxSecret).values({
			userId,
			projectId: 'due-project',
			name: 'EXAMPLE',
			encryptedValue: 'new-encrypted-value',
		});
		const reactivated = await readState();
		await cleanupExpiredWorkspaces(now);
		expect(await readState()).toEqual(reactivated);
	});

	it('purges workspace credentials while preserving content, story sharing, and other orgs’ credentials', async () => {
		const target = 'credential-target';
		const other = 'credential-other';
		const { userId } = await seedWorkspaceCleanup({
			[target]: { cleanupNoticeId: 'credential-notice', cleanupDeadlineAt: past },
			[other]: { cleanupNoticeId: 'other-credential-notice', cleanupDeadlineAt: future },
		});
		const slackSettings = {
			slackBotToken: 'bot-token',
			slackSigningSecret: 'signing-secret',
			slackllmProvider: 'openai',
			slackllmModelId: 'model',
		};
		for (const orgId of [target, other]) {
			const projectId = `${orgId}-project`;
			const providerId = `sso-${orgId}`;
			const storyId = `story-${orgId}`;
			const shareId = `share-${orgId}`;
			const guestId = `guest-${orgId}`;
			await db
				.update(s.organization)
				.set({ googleClientSecret: 'google-secret' })
				.where(eq(s.organization.id, orgId));
			await db.update(s.project).set({ slackSettings }).where(eq(s.project.id, projectId));
			await db.insert(s.orgMember).values({ orgId, userId, role: 'admin' });
			await db
				.insert(s.apiKey)
				.values({ orgId, name: 'Deploy', keyHash: `hash-${orgId}`, keyPrefix: 'prefix', createdBy: userId });
			await db.insert(s.ssoProvider).values({
				organizationId: orgId,
				providerId,
				issuer: 'https://idp.example',
				domain: `${orgId}.example`,
				oidcConfig: JSON.stringify({ clientSecret: 'oidc-secret' }),
			});
			await db.insert(s.account).values({
				id: providerId,
				accountId: userId,
				userId,
				providerId,
				accessToken: 'sso-access',
				refreshToken: 'sso-refresh',
			});
			await db.insert(s.projectWarehouseCredentials).values({
				projectId,
				connectionName: 'primary',
				provider: 'postgres',
				encryptedCredentials: 'warehouse-secret',
			});
			await db.insert(s.warehouseProvisioningJob).values({
				orgId,
				userId,
				projectName: 'Setup',
				provider: 'postgres',
				status: orgId === target ? 'queued' : 'failed',
				encryptedCredentials: 'provisioning-secret',
			});
			await db.insert(s.projectLlmConfig).values([
				{
					projectId,
					name: 'Custom',
					provider: 'openai',
					apiKey: 'model-key',
					credentials: { token: 'model-token' },
				},
				{ projectId, name: 'Global', provider: 'openai', credentialSource: 'env', apiKey: '' },
			]);
			await db.insert(s.projectDecisionConfig).values({ projectId, provider: 'openai', apiKey: 'decision-key' });
			await db
				.insert(s.contextRecommendationConfig)
				.values({ projectId, encryptedGithubAccessToken: 'github-token' });
			await db
				.insert(s.mcpOAuthClient)
				.values({ projectId, serverName: 'remote', clientId: 'client', clientSecret: 'mcp-secret' });
			await db
				.insert(s.mcpUserToken)
				.values({ projectId, userId, serverName: 'remote', refreshToken: 'mcp-refresh' });
			await db
				.insert(s.mcpAppSession)
				.values({ projectId, userId, tokenHash: `mcp-session-${orgId}`, expiresAt: future });
			await db.insert(s.chat).values({ projectId, userId, title: 'Saved chat' });
			await db.insert(s.story).values({ id: storyId, projectId, userId, slug: 'saved', title: 'Saved story' });
			await db.insert(s.storyPublicLink).values({ storyId, projectId, token: `link-${orgId}` });
			await db.insert(s.sharedStory).values({ id: shareId, storyId, projectId, userId });
			await db
				.insert(s.sharedStoryGuest)
				.values({ id: guestId, sharedStoryId: shareId, email: 'guest@example.com' });
			await db.insert(s.sharedStoryGuestChallenge).values({ guestId, codeHash: 'code-hash', expiresAt: future });
		}
		await db
			.insert(s.account)
			.values({ id: 'personal', accountId: userId, userId, providerId: 'github', accessToken: 'personal-token' });

		await cleanupExpiredWorkspaces(now);

		const otherProjectId = `${other}-project`;
		for (const table of [s.projectWarehouseCredentials, s.mcpOAuthClient, s.mcpUserToken, s.mcpAppSession]) {
			expect(await db.select({ projectId: table.projectId }).from(table)).toEqual([
				{ projectId: otherProjectId },
			]);
		}
		expect(await db.select({ orgId: s.apiKey.orgId }).from(s.apiKey)).toEqual([{ orgId: other }]);
		expect(await db.select({ organizationId: s.ssoProvider.organizationId }).from(s.ssoProvider)).toEqual([
			{ organizationId: other },
		]);
		expect(
			await db
				.select()
				.from(s.storyPublicLink)
				.where(eq(s.storyPublicLink.storyId, `story-${target}`)),
		).toMatchObject([{ token: `link-${target}` }]);
		expect(
			await db
				.select()
				.from(s.sharedStoryGuest)
				.where(eq(s.sharedStoryGuest.id, `guest-${target}`)),
		).toMatchObject([{ email: 'guest@example.com', revokedAt: null }]);
		expect(
			await db
				.select()
				.from(s.sharedStoryGuestChallenge)
				.where(eq(s.sharedStoryGuestChallenge.guestId, `guest-${target}`)),
		).toMatchObject([{ codeHash: 'code-hash' }]);
		expect(
			await db
				.select()
				.from(s.account)
				.where(eq(s.account.id, `sso-${target}`)),
		).toMatchObject([{ accessToken: null, refreshToken: null }]);
		expect(await db.select().from(s.account).where(eq(s.account.id, 'personal'))).toMatchObject([
			{ accessToken: 'personal-token' },
		]);
		expect(
			await db
				.select()
				.from(s.account)
				.where(eq(s.account.id, `sso-${other}`)),
		).toMatchObject([{ accessToken: 'sso-access', refreshToken: 'sso-refresh' }]);
		expect(await db.select().from(s.organization).where(eq(s.organization.id, target))).toMatchObject([
			{ googleClientSecret: null },
		]);
		expect(
			await db.select().from(s.warehouseProvisioningJob).where(eq(s.warehouseProvisioningJob.orgId, target)),
		).toMatchObject([{ status: 'cancelled', encryptedCredentials: null }]);
		const projectId = `${target}-project`;
		expect(
			await db
				.select()
				.from(s.projectLlmConfig)
				.where(eq(s.projectLlmConfig.projectId, projectId))
				.orderBy(s.projectLlmConfig.name),
		).toMatchObject([
			{ name: 'Custom', apiKey: '', credentials: null, disabledAt: now },
			{ name: 'Global', disabledAt: null },
		]);
		expect(
			await db.select().from(s.projectDecisionConfig).where(eq(s.projectDecisionConfig.projectId, projectId)),
		).toMatchObject([{ apiKey: null, credentials: null }]);
		expect(
			await db
				.select()
				.from(s.contextRecommendationConfig)
				.where(eq(s.contextRecommendationConfig.projectId, projectId)),
		).toMatchObject([{ encryptedGithubAccessToken: null }]);
		expect(await db.select().from(s.project).where(eq(s.project.id, projectId))).toMatchObject([
			{ slackSettings: null },
		]);
		expect(
			await applySlackTransportSettings({
				projectId,
				botToken: 'boot-token',
				signingSecret: 'boot-secret',
				transportMode: 'webhook',
				appToken: '',
			}),
		).toBeNull();
		expect(await db.select().from(s.chat).where(eq(s.chat.projectId, projectId))).toMatchObject([
			{ title: 'Saved chat' },
		]);
		expect(await db.select().from(s.story).where(eq(s.story.projectId, projectId))).toMatchObject([
			{ title: 'Saved story' },
		]);
		expect(await db.select().from(s.orgMember).where(eq(s.orgMember.orgId, target))).toMatchObject([
			{ userId, role: 'admin' },
		]);
	});

	it('rolls back deactivation and secret deletion if clearing environment variables fails, and retries', async () => {
		const { readState } = await seedWorkspaceCleanup({
			retry: { cleanupNoticeId: 'retry-notice', cleanupDeadlineAt: past },
		});
		const before = await readState();
		const restoreUpdates = failUpdatesOf(db, 'project');
		try {
			await expect(cleanupExpiredWorkspaces(now)).rejects.toThrow('Workspace cleanup failed for 1 organization');
			expect(await readState()).toEqual(before);
		} finally {
			restoreUpdates();
		}

		await cleanupExpiredWorkspaces(now);
		expect(await readState()).toMatchObject({
			organizations: [{ id: 'retry', deactivatedAt: now, cleanupNoticeId: null, cleanupDeadlineAt: null }],
			projects: [{ id: 'retry-project', envVars: {} }],
			secrets: [],
		});
	});
});

async function seedWorkspaceCleanup(
	workspaces: Record<
		string,
		Pick<NewOrganization, 'cleanupNoticeId' | 'cleanupDeadlineAt' | 'cleanupCancelledAt' | 'deactivatedAt'>
	>,
) {
	const ids = Object.keys(workspaces);
	const userId = 'cleanup-secret-owner';
	const org = s.organization;
	const project = s.project;
	const secret = s.sandboxSecret;
	onTestFinished(async () => {
		await db.delete(org).where(inArray(org.id, ids));
		await db.delete(s.user).where(eq(s.user.id, userId));
	});

	await db.insert(s.user).values({ id: userId, name: 'Secret Owner', email: 'secret-owner@example.com' });
	await db.insert(org).values(ids.map((id) => ({ id, name: id, slug: id, ...workspaces[id] })));
	const projects = ids.flatMap((id) =>
		(id === 'due' ? ['project', 'second-project'] : ['project']).map((name) => ({
			id: `${id}-${name}`,
			orgId: id,
			name,
			type: 'local' as const,
			path: `/tmp/${id}-${name}`,
			envVars: { EXAMPLE: 'existing-value' },
		})),
	);
	await db.insert(project).values(projects);
	await db
		.insert(secret)
		.values(
			projects.map(({ id }) => ({ userId, projectId: id, name: 'EXAMPLE', encryptedValue: 'encrypted-value' })),
		);

	return {
		userId,
		async readState() {
			return {
				organizations: await db
					.select({
						id: org.id,
						deactivatedAt: org.deactivatedAt,
						cleanupNoticeId: org.cleanupNoticeId,
						cleanupDeadlineAt: org.cleanupDeadlineAt,
						cleanupCancelledAt: org.cleanupCancelledAt,
					})
					.from(org)
					.where(inArray(org.id, ids))
					.orderBy(org.id),
				projects: await db
					.select({ id: project.id, orgId: project.orgId, envVars: project.envVars })
					.from(project)
					.where(inArray(project.orgId, ids))
					.orderBy(project.id),
				secrets: await db.select().from(secret).where(eq(secret.userId, userId)).orderBy(secret.projectId),
			};
		},
	};
}
