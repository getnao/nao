import { fileURLToPath } from 'node:url';

import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/postgres-js';
import { migrate } from 'drizzle-orm/postgres-js/migrator';
import postgres from 'postgres';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

import { createPostgresDatabase } from '../helpers/e2e-server';

const serverUrl = process.env.E2E_POSTGRES_URL;
let database: Awaited<ReturnType<typeof createPostgresDatabase>> | undefined;
let client: ReturnType<typeof postgres>;
let appDb: ReturnType<typeof drizzle>;
let schema: typeof import('../../src/db/pg-schema');
let chats: typeof import('../../src/queries/chat.queries');
let billing: typeof import('../../src/queries/billing.queries');
let cleanupExpiredWorkspaces: typeof import('../../src/queries/organization.queries').cleanupExpiredWorkspaces;
let steps: typeof import('../../src/db/query-steps');

vi.mock('../../src/db/db', () => ({ db: appDb }));
vi.mock('../../src/services/onboarding/onboarding-rules', () => ({ generateOnboardingRules: vi.fn() }));

describe.skipIf(!serverUrl)('workspace cleanup on PostgreSQL', () => {
	beforeAll(async () => {
		database = await createPostgresDatabase(serverUrl!);
		client = postgres(database.url);
		appDb = drizzle(client);
		await migrate(appDb, {
			migrationsFolder: fileURLToPath(new URL('../../migrations-postgres', import.meta.url)),
		});
		vi.stubEnv('MODE', 'test');
		vi.stubEnv('DB_URI', database.url);
		vi.stubEnv('NAO_MODE', 'cloud');
		vi.stubEnv('NAO_DEFAULT_PROJECT_PATH', '');
		vi.stubEnv('CLOUD_GITHUB_PROJECT_SKIP_PUBLISHING', 'true');
		schema = await import('../../src/db/pg-schema');
		chats = await import('../../src/queries/chat.queries');
		billing = await import('../../src/queries/billing.queries');
		({ cleanupExpiredWorkspaces } = await import('../../src/queries/organization.queries'));
		steps = await import('../../src/db/query-steps');
	});

	afterAll(async () => {
		vi.unstubAllEnvs();
		await client?.end({ timeout: 5 });
		await database?.drop();
	});

	it('waits for an in-flight message, then cancels cleanup when it sees that message', async () => {
		const workspace = await seedWorkspace('message-first');
		const saved = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const writer = steps.runStepsInTransaction(function* () {
			yield* chats.upsertMessageSteps({ chatId: workspace.chatId, role: 'user', source: 'mcp', parts: [] });
			yield* steps.call({
				sync: () => {
					throw new Error('Expected PostgreSQL');
				},
				promise: async () => {
					saved.resolve();
					await release.promise;
				},
			});
		});
		let cleanup: Promise<void> | undefined;
		try {
			await Promise.race([saved.promise, writer]);
			cleanup = cleanupExpiredWorkspaces();
			await expectWaitingQuery('%for no key update%');
			release.resolve();
			await Promise.all([writer, cleanup]);
			expect(await workspace.read()).toMatchObject({
				deactivatedAt: null,
				cleanupCancelledAt: expect.any(Date),
				envVars: { TEST_SECRET: 'example' },
			});
		} finally {
			release.resolve();
			await Promise.allSettled([writer, cleanup]);
		}
	});

	it('rejects a new message when cleanup gets the organization lock first', async () => {
		const workspace = await seedWorkspace('cleanup-first');
		const locked = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const blocker = client.begin(async (tx) => {
			await tx`select id from project where id = ${workspace.projectId} for no key update`;
			locked.resolve();
			await release.promise;
		});
		let cleanup: Promise<void> | undefined;
		let writer: Promise<unknown> | undefined;
		try {
			await Promise.race([locked.promise, blocker]);
			cleanup = cleanupExpiredWorkspaces();
			await expectWaitingQuery('update "project"%');
			writer = chats.createChat(
				{ id: 'late-chat', projectId: workspace.projectId, userId: workspace.userId },
				{ text: 'Am I too late?', source: 'web' },
			);
			void writer.catch(() => undefined);
			await expectWaitingQuery('%for share%');
			release.resolve();
			await cleanup;
			await expect(writer).rejects.toThrow('Cannot send messages to a deactivated workspace.');
			expect(await workspace.read()).toMatchObject({ deactivatedAt: expect.any(Date), envVars: {} });
			expect(await appDb.select().from(schema.chat).where(eq(schema.chat.id, 'late-chat'))).toEqual([]);
		} finally {
			release.resolve();
			await Promise.allSettled([blocker, cleanup, writer]);
		}
	});

	it('waits for a paid subscription projection before deciding whether to delete credentials', async () => {
		const workspace = await seedWorkspace('paid-first');
		const stripeCustomerId = 'cus_paid';
		await appDb.insert(schema.organizationBilling).values({ orgId: workspace.id, stripeCustomerId });
		const { token } = await billing.claimBillingSync(workspace.id, stripeCustomerId);
		const locked = Promise.withResolvers<void>();
		const release = Promise.withResolvers<void>();
		const blocker = client.begin(async (tx) => {
			await tx`select org_id from organization_billing where org_id = ${workspace.id} for update`;
			locked.resolve();
			await release.promise;
		});
		let projection: Promise<boolean> | undefined;
		let cleanup: Promise<void> | undefined;
		try {
			await Promise.race([locked.promise, blocker]);
			projection = billing.updateSubscriptionProjection(workspace.id, token, {
				billingPlan: 'cloud_unlimited_monthly_v1',
				billingStatus: 'active',
				stripeCustomerId,
				stripeSubscriptionId: 'sub_paid',
				stripePriceId: 'price_paid',
				seatQuantity: 1,
				stripeSubscriptionScheduleId: null,
				pendingBillingPlan: null,
				pendingSeatQuantity: null,
				trialStartedAt: null,
				trialEndsAt: null,
				currentPeriodStartsAt: null,
				currentPeriodEndsAt: null,
				cancellationScheduled: false,
				hasDefaultPaymentMethod: true,
				billingAccessEndsAt: null,
			});
			await expectWaitingQuery('update "organization_billing"%');
			let cleanupFinished = false;
			cleanup = cleanupExpiredWorkspaces(new Date(), async () => false).then(() => {
				cleanupFinished = true;
			});
			await expectWaitingQuery('%for no key update%', () => cleanupFinished);
			release.resolve();
			await expect(projection).resolves.toBe(true);
			await cleanup;
			expect(await workspace.read()).toMatchObject({
				deactivatedAt: null,
				envVars: { TEST_SECRET: 'example' },
			});
		} finally {
			release.resolve();
			await Promise.allSettled([blocker, projection, cleanup]);
		}
	});
});

async function seedWorkspace(id: string) {
	const userId = `${id}-user`;
	const projectId = `${id}-project`;
	const chatId = `${id}-chat`;
	await appDb.insert(schema.user).values({ id: userId, name: id, email: `${id}@example.test` });
	await appDb.insert(schema.organization).values({
		id,
		name: id,
		slug: id,
		cleanupNoticeId: `${id}-notice`,
		cleanupDeadlineAt: new Date(Date.now() - 60_000),
	});
	await appDb.insert(schema.project).values({
		id: projectId,
		orgId: id,
		name: id,
		type: 'local',
		path: `/tmp/${id}`,
		envVars: { TEST_SECRET: 'example' },
	});
	await appDb.insert(schema.chat).values({ id: chatId, projectId, userId });
	return {
		id,
		userId,
		projectId,
		chatId,
		async read() {
			const [state] = await appDb
				.select({
					deactivatedAt: schema.organization.deactivatedAt,
					cleanupCancelledAt: schema.organization.cleanupCancelledAt,
					envVars: schema.project.envVars,
				})
				.from(schema.organization)
				.innerJoin(schema.project, eq(schema.project.orgId, schema.organization.id))
				.where(eq(schema.organization.id, id));
			return state;
		},
	};
}

async function expectWaitingQuery(pattern: string, finished?: () => boolean) {
	await vi.waitFor(
		async () => {
			if (finished?.()) {
				return;
			}
			const [result] = await client<{ waiting: boolean }[]>`
			select exists (
				select 1 from pg_stat_activity where datname = current_database()
				and wait_event_type = 'Lock' and query ilike ${pattern}
			) as waiting`;
			expect(result.waiting).toBe(true);
		},
		{ timeout: 5_000 },
	);
}
