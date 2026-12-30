import { env, isCloud } from '../env';
import {
	cleanupExpiredWorkspaces,
	createWorkspaceCleanupNotice,
	getWorkspaceWarningDelivery,
	listOrganizationsForWorkspaceWarning,
	recordWorkspaceWarningDelivery,
} from '../queries/organization.queries';
import { emailService } from '../services/email';
import { hasStripeBillingProtection } from '../services/stripe.service';
import { buildWorkspaceCleanupEmail } from '../utils/email-builders';
import { logger, serializeError } from '../utils/logger';

export const WORKSPACE_CLEANUP_JOB_NAME = 'workspace.cleanup';

export async function workspaceCleanupHandler(): Promise<void> {
	if (!isCloud) {
		return;
	}

	const failures: unknown[] = [];
	try {
		await cleanupExpiredWorkspaces(new Date(), hasStripeBillingProtection);
	} catch (error) {
		failures.push(error);
	}
	try {
		if (emailService.isEnabled()) {
			await sendWorkspaceWarnings();
		}
	} catch (error) {
		failures.push(error);
	}

	if (failures.length === 1) {
		throw failures[0];
	}
	if (failures.length > 1) {
		throw new AggregateError(failures, 'Workspace cleanup and warnings both failed');
	}
}

async function sendWorkspaceWarnings(): Promise<void> {
	const failures: Error[] = [];
	for (const { id, noticeId, cancelledAt } of await listOrganizationsForWorkspaceWarning(new Date())) {
		try {
			const currentNoticeId =
				noticeId && !cancelledAt ? noticeId : await createWorkspaceCleanupNotice(id, new Date());
			if (currentNoticeId) {
				await sendWorkspaceWarning(currentNoticeId);
			}
		} catch (error) {
			failures.push(new Error(`Workspace warning failed for organization ${id}`, { cause: error }));
		}
	}
	if (failures.length > 0) {
		throw new AggregateError(failures, `Workspace warnings failed for ${failures.length} organization(s)`);
	}
}

async function sendWorkspaceWarning(noticeId: string): Promise<void> {
	const delivery = await getWorkspaceWarningDelivery(noticeId, new Date());
	if (!delivery) {
		return;
	}

	const { organizationName, admins, notifiedAdminIds } = delivery;
	const keepWorkspaceUrl = new URL(`/keep-workspace/${noticeId}`, env.BETTER_AUTH_URL).href;
	let { deadline } = delivery;
	for (const admin of admins) {
		const address = admin.email.trim();
		if (!address || notifiedAdminIds.includes(admin.id)) {
			continue;
		}
		if (deadline && deadline <= new Date()) {
			break;
		}
		try {
			const email = await buildWorkspaceCleanupEmail(admin, { organizationName, deadline, keepWorkspaceUrl });
			await emailService.sendEmail(address, email, { throwOnError: true });
		} catch (error) {
			logger.warn('Workspace warning email will be retried if the notice is still open', {
				source: 'system',
				context: { noticeId, adminId: admin.id, error: serializeError(error) },
			});
			continue;
		}
		const recorded = await recordWorkspaceWarningDelivery(noticeId, notifiedAdminIds, admin.id, new Date());
		if (!recorded) {
			return;
		}
		notifiedAdminIds.push(admin.id);
		deadline = recorded.deadline;
	}
}
