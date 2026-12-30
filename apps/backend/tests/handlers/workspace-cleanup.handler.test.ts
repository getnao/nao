import { eq } from 'drizzle-orm';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import s, { type NewOrganization } from '../../src/db/abstractSchema';
import { db } from '../../src/db/db';
import { workspaceCleanupHandler } from '../../src/handlers/workspace-cleanup.handler';
import { cancelWorkspaceCleanup, getWorkspaceCleanupNotice } from '../../src/queries/organization.queries';
import { emailService } from '../../src/services/email';
import { hasStripeBillingProtection } from '../../src/services/stripe.service';
import { serializeError } from '../../src/utils/logger';
import { failUpdatesOf } from '../helpers/in-memory-db';

vi.mock('../../src/db/db', async () => {
	const { createInMemoryDbWithInlineTransactions } = await import('../helpers/in-memory-db');
	return { db: createInMemoryDbWithInlineTransactions() };
});

const deployment = vi.hoisted(() => ({ isCloud: true }));

vi.mock('../../src/env', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/env')>()),
	get isCloud() {
		return deployment.isCloud;
	},
}));

vi.mock('../../src/services/email', () => ({
	emailService: { isEnabled: vi.fn(), sendEmail: vi.fn() },
}));

vi.mock('../../src/services/stripe.service', async (importOriginal) => ({
	...(await importOriginal<typeof import('../../src/services/stripe.service')>()),
	hasStripeBillingProtection: vi.fn(),
}));

const DAY = 86_400_000;
const NOW = Date.UTC(2027, 0, 3, 12);
const PRIMARY_ADMIN = { id: 'admin', name: 'Admin', email: 'admin@example.com' };
const SECOND_ADMIN = { id: 'second', name: 'Second admin', email: 'second@example.com' };
const MEMBER = { id: 'member', name: 'Member', email: 'member@example.com' };
const sendEmail = vi.mocked(emailService.sendEmail);

beforeEach(async () => {
	vi.useFakeTimers({ toFake: ['Date'] });
	vi.setSystemTime(NOW);
	deployment.isCloud = true;
	vi.mocked(emailService.isEnabled).mockReturnValue(true);
	sendEmail.mockReset().mockResolvedValue(undefined);
	vi.mocked(hasStripeBillingProtection).mockReset();
	await db.insert(s.user).values([PRIMARY_ADMIN, SECOND_ADMIN, MEMBER]);
});

afterEach(async () => {
	vi.useRealTimers();
	await db.delete(s.organization);
	await db.delete(s.user);
});

afterAll(() => db.$client.close());

describe('hourly workspace cleanup', () => {
	it('leaves self-hosted workspaces untouched, even with an expired notice', async () => {
		deployment.isCloud = false;
		await seedWorkspace('expired', { cleanupNoticeId: 'old-notice', cleanupDeadlineAt: new Date(NOW - DAY) });
		await seedWorkspace('idle');

		await workspaceCleanupHandler();

		expect(await readWorkspace('expired')).toMatchObject({ deactivatedAt: null, cleanupNoticeId: 'old-notice' });
		const [project] = await db.select().from(s.project).where(eq(s.project.orgId, 'expired'));
		expect(project.envVars).toEqual({ EXAMPLE: 'value' });
		expect(await readWorkspace('idle')).toMatchObject({ cleanupNoticeId: null });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it('warns only admins of old, inactive organizations without a pending notice', async () => {
		await seedWorkspace('idle');
		await seedWorkspace('active');
		await seedWorkspace('young', { createdAt: new Date(NOW - 29 * DAY) });
		await seedWorkspace('deactivated', { deactivatedAt: new Date(NOW - DAY) });
		await seedWorkspace('pending', { cleanupNoticeId: 'old-notice', cleanupDeadlineAt: new Date(NOW + DAY) });
		await db.insert(s.organizationBilling).values({
			orgId: 'idle',
			billingPlan: 'team',
			billingStatus: 'canceled',
			stripeSubscriptionId: 'sub_ended',
		});
		await db.insert(s.chatMessage).values([
			{ chatId: 'active-chat', role: 'user', source: 'mcp', createdAt: new Date(NOW) },
			{ chatId: 'idle-chat', role: 'user', source: 'automation', createdAt: new Date(NOW) },
			{ chatId: 'idle-chat', role: 'user', source: 'test', createdAt: new Date(NOW) },
			{ chatId: 'idle-chat', role: 'assistant', source: 'mcp', createdAt: new Date(NOW) },
		]);

		await workspaceCleanupHandler();
		await workspaceCleanupHandler();

		const { cleanupNoticeId, cleanupDeadlineAt } = await readWorkspace('idle');
		expect(cleanupNoticeId).toBeTruthy();
		expect(cleanupDeadlineAt).toEqual(new Date(NOW + 5 * DAY));
		expect(sendEmail.mock.calls.map(([to]) => to).sort()).toEqual([PRIMARY_ADMIN.email, SECOND_ADMIN.email]);
		expect(sendEmail.mock.calls[0]?.[1].html).toContain(`/keep-workspace/${cleanupNoticeId}`);
		expect(sendEmail.mock.calls[0]?.[1].html).toContain('has sent a message in nao in the past 30 days');
		expect(await readWorkspace('active')).toMatchObject({ cleanupNoticeId: null });
		expect(await readWorkspace('young')).toMatchObject({ cleanupNoticeId: null });
		expect(await readWorkspace('deactivated')).toMatchObject({ cleanupNoticeId: null });
		expect(await readWorkspace('pending')).toMatchObject({ cleanupNoticeId: 'old-notice' });
	});

	it.each([
		{ billingStatus: 'active', cancellationScheduled: true },
		{ billingStatus: 'past_due', cancellationScheduled: false },
	] as const)('protects orgs with a $billingStatus paid subscription from warnings and cleanup', async (billing) => {
		await seedWorkspace('paid');
		await seedWorkspace('upgrades');
		await db.insert(s.organizationBilling).values({
			...billing,
			orgId: 'paid',
			billingPlan: 'team',
			stripeSubscriptionId: 'sub_paid',
		});

		await workspaceCleanupHandler();
		expect(await readWorkspace('paid')).toMatchObject({ cleanupNoticeId: null });
		expect(sendEmail).toHaveBeenCalledTimes(2);
		const { cleanupNoticeId: noticeId, cleanupDeadlineAt: deadline } = await readWorkspace('upgrades');
		expect(noticeId).toBeTruthy();
		vi.setSystemTime(NOW + DAY);
		await db.insert(s.organizationBilling).values({
			...billing,
			orgId: 'upgrades',
			billingPlan: 'team',
			stripeSubscriptionId: 'sub_upgraded',
		});

		expect(await getWorkspaceCleanupNotice(noticeId!, PRIMARY_ADMIN.id)).toMatchObject({ status: 'cancelled' });
		vi.setSystemTime(deadline!);
		sendEmail.mockClear();
		await workspaceCleanupHandler();

		expect(await readWorkspace('upgrades')).toMatchObject({
			deactivatedAt: null,
			cleanupNoticeId: noticeId,
			cleanupCancelledAt: deadline,
		});
		const [project] = await db.select().from(s.project).where(eq(s.project.orgId, 'upgrades'));
		expect(project.envVars).toEqual({ EXAMPLE: 'value' });
		expect(sendEmail).not.toHaveBeenCalled();
	});

	it.each(['protected', 'unavailable', 'unprotected'] as const)(
		'handles a %s Stripe billing check before deleting credentials',
		async (result) => {
			await seedWorkspace('expired', { cleanupNoticeId: 'old-notice', cleanupDeadlineAt: new Date(NOW - DAY) });
			await db.insert(s.organizationBilling).values({ orgId: 'expired', stripeCustomerId: 'cus_pending' });
			const check = vi.mocked(hasStripeBillingProtection);
			if (result === 'unavailable') {
				check.mockRejectedValue(new Error('Stripe unavailable'));
				await expect(workspaceCleanupHandler()).rejects.toThrow('Workspace cleanup failed');
			} else {
				check.mockResolvedValue(result === 'protected');
				await workspaceCleanupHandler();
			}

			expect(check).toHaveBeenCalledExactlyOnceWith('cus_pending');
			expect((await readWorkspace('expired')).deactivatedAt).toEqual(
				result === 'unprotected' ? new Date(NOW) : null,
			);
			const [project] = await db.select().from(s.project).where(eq(s.project.orgId, 'expired'));
			expect(project.envVars).toEqual(result === 'unprotected' ? {} : { EXAMPLE: 'value' });
		},
	);

	it('reports both failures when cleanup and warning creation fail in the same run', async () => {
		await seedWorkspace('expired', { cleanupNoticeId: 'old-notice', cleanupDeadlineAt: new Date(NOW - DAY) });
		await db.insert(s.organizationBilling).values({ orgId: 'expired', stripeCustomerId: 'cus_pending' });
		await seedWorkspace('idle');
		vi.mocked(hasStripeBillingProtection).mockRejectedValue(new Error('Stripe unavailable'));

		const restoreUpdates = failUpdatesOf(db, 'organization');
		try {
			const error = await workspaceCleanupHandler().catch((error: unknown) => error);
			expect(error).toBeInstanceOf(AggregateError);
			const logError = serializeError(error);
			expect(logError).toMatchObject({
				errors: [
					{
						errors: [
							{
								message: 'Workspace cleanup failed for organization expired',
								cause: { message: 'Stripe unavailable' },
							},
						],
					},
					{ errors: [{ message: 'Workspace warning failed for organization idle' }] },
				],
			});
			expect(JSON.stringify(logError)).toContain('disk full');
		} finally {
			restoreUpdates();
		}
	});

	it('does not arm cleanup until SMTP accepts a warning, then retries only the missing delivery', async () => {
		await seedWorkspace('idle');
		sendEmail.mockRejectedValue(new Error('SMTP unavailable'));
		await workspaceCleanupHandler();
		const unarmed = await readWorkspace('idle');
		const noticeId = unarmed.cleanupNoticeId!;
		expect(noticeId).toBeTruthy();
		expect(unarmed.cleanupDeadlineAt).toBeNull();
		expect(await getWorkspaceCleanupNotice(noticeId, PRIMARY_ADMIN.id)).toMatchObject({ status: 'pending' });

		const acceptedAt = NOW + 6 * DAY + 120_000;
		vi.setSystemTime(acceptedAt - 120_000);
		sendEmail.mockClear().mockImplementation(async (to) => {
			if (to === SECOND_ADMIN.email) {
				throw new Error('recipient rejected');
			}
			vi.setSystemTime(acceptedAt);
		});
		await workspaceCleanupHandler();
		const expectedDeadline = new Date(acceptedAt + 5 * DAY);
		expect(await readWorkspace('idle')).toMatchObject({
			deactivatedAt: null,
			cleanupNoticeId: noticeId,
			cleanupDeadlineAt: expectedDeadline,
			cleanupNotifiedAdminIds: [PRIMARY_ADMIN.id],
		});

		vi.setSystemTime(acceptedAt + DAY);
		sendEmail.mockReset().mockResolvedValue(undefined);
		await workspaceCleanupHandler();
		expect(sendEmail).toHaveBeenCalledExactlyOnceWith(
			SECOND_ADMIN.email,
			expect.objectContaining({ html: expect.stringContaining(`/keep-workspace/${noticeId}`) }),
			{ throwOnError: true },
		);
		expect(await readWorkspace('idle')).toMatchObject({ cleanupDeadlineAt: expectedDeadline });
		vi.setSystemTime(expectedDeadline.getTime() - 1);
		await workspaceCleanupHandler();
		expect(await readWorkspace('idle')).toMatchObject({ deactivatedAt: null });
		vi.setSystemTime(expectedDeadline);
		await workspaceCleanupHandler();
		expect(await readWorkspace('idle')).toMatchObject({ deactivatedAt: expectedDeadline, cleanupNoticeId: null });
	});

	it.each([
		{ source: 'mcp', messageDay: 2, cleanupDay: 5, warnAgain: false },
		{ source: 'web', messageDay: 1, cleanupDay: 36, warnAgain: true },
	] as const)(
		'preserves settings after a $source message on day $messageDay and a check on day $cleanupDay',
		async ({ source, messageDay, cleanupDay, warnAgain }) => {
			await seedWorkspace('resumed');
			await workspaceCleanupHandler();
			const { cleanupNoticeId: noticeId } = await readWorkspace('resumed');
			const messageAt = new Date(NOW + messageDay * DAY);
			await db.insert(s.chatMessage).values({
				chatId: 'resumed-chat',
				role: 'user',
				source,
				createdAt: messageAt,
			});

			vi.setSystemTime(messageAt);
			expect(await getWorkspaceCleanupNotice(noticeId!, SECOND_ADMIN.id)).toMatchObject({ status: 'cancelled' });
			expect(await cancelWorkspaceCleanup(noticeId!, SECOND_ADMIN.id)).toBe(true);
			expect((await readWorkspace('resumed')).cleanupCancelledAt).toBeNull();
			vi.setSystemTime(NOW + cleanupDay * DAY);
			expect(await getWorkspaceCleanupNotice(noticeId!, SECOND_ADMIN.id)).toMatchObject({ status: 'cancelled' });
			expect(await getWorkspaceCleanupNotice(noticeId!, MEMBER.id)).toBeNull();
			await workspaceCleanupHandler();
			const current = await readWorkspace('resumed');
			expect(current.deactivatedAt).toBeNull();
			if (warnAgain) {
				expect(current.cleanupNoticeId).toBeTruthy();
				expect(current.cleanupNoticeId).not.toBe(noticeId);
				expect(await getWorkspaceCleanupNotice(noticeId!, SECOND_ADMIN.id)).toBeNull();
			} else {
				expect(current).toMatchObject({ cleanupNoticeId: noticeId, cleanupCancelledAt: messageAt });
				expect(await getWorkspaceCleanupNotice(noticeId!, SECOND_ADMIN.id)).toMatchObject({
					status: 'cancelled',
				});
			}
			const [project] = await db.select().from(s.project).where(eq(s.project.orgId, 'resumed'));
			expect(project.envVars).toEqual({ EXAMPLE: 'value' });
		},
	);

	it('waits 30 days before warning again after an admin confirms from the email link', async () => {
		await seedWorkspace('kept');
		sendEmail.mockImplementationOnce(async () => {
			const { cleanupNoticeId } = await readWorkspace('kept');
			expect(await cancelWorkspaceCleanup(cleanupNoticeId!, PRIMARY_ADMIN.id)).toBe(true);
		});
		await workspaceCleanupHandler();
		const { cleanupNoticeId } = await readWorkspace('kept');
		expect(await readWorkspace('kept')).toMatchObject({
			cleanupDeadlineAt: null,
			cleanupCancelledAt: new Date(NOW),
		});
		expect(await getWorkspaceCleanupNotice(cleanupNoticeId!, SECOND_ADMIN.id)).toMatchObject({
			status: 'cancelled',
		});

		sendEmail.mockClear();
		vi.setSystemTime(NOW + 30 * DAY - 1);
		await workspaceCleanupHandler();
		expect(sendEmail).not.toHaveBeenCalled();
		expect(await readWorkspace('kept')).toMatchObject({ cleanupNoticeId });
		vi.setSystemTime(NOW + 30 * DAY);
		await workspaceCleanupHandler();
		expect(sendEmail).toHaveBeenCalledTimes(2);
		expect((await readWorkspace('kept')).cleanupNoticeId).not.toBe(cleanupNoticeId);
	});

	it('does not start a notice when email is disabled', async () => {
		await seedWorkspace('idle');
		vi.mocked(emailService.isEnabled).mockReturnValue(false);

		await workspaceCleanupHandler();

		expect(sendEmail).not.toHaveBeenCalled();
		expect(await readWorkspace('idle')).toMatchObject({ cleanupNoticeId: null, cleanupDeadlineAt: null });
	});
});

async function seedWorkspace(id: string, values: Partial<NewOrganization> = {}) {
	await db.insert(s.organization).values({ id, name: id, slug: id, createdAt: new Date(NOW - 30 * DAY), ...values });
	await db.insert(s.orgMember).values([
		{ orgId: id, userId: PRIMARY_ADMIN.id, role: 'admin' },
		{ orgId: id, userId: SECOND_ADMIN.id, role: 'admin' },
		{ orgId: id, userId: MEMBER.id, role: 'user' },
	]);
	await db.insert(s.project).values({
		id: `${id}-project`,
		orgId: id,
		name: id,
		type: 'local',
		path: `/tmp/${id}-project`,
		envVars: { EXAMPLE: 'value' },
	});
	await db.insert(s.chat).values({ id: `${id}-chat`, projectId: `${id}-project`, userId: PRIMARY_ADMIN.id });
}

async function readWorkspace(id: string) {
	const [org] = await db.select().from(s.organization).where(eq(s.organization.id, id));
	return org;
}
