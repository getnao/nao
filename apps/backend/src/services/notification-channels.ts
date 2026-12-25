import type { NotificationCategory, NotificationChannel } from '@nao/shared/types';
import { isProblemNotification } from '@nao/shared/types';

import { env } from '../env';
import * as notificationQueries from '../queries/notification.queries';
import * as notificationUnsubscribeQueries from '../queries/notification-unsubscribe.queries';
import type { CreatedEmail, EmailAttachment } from '../types/email';
import type { NotificationRecipient, NotificationTable } from '../types/notification';
import { buildNotificationEmail } from '../utils/email-builders';
import { logger } from '../utils/logger';
import { getAppName } from './branding.service';
import { emailService } from './email';
import {
	buildCategoryUnsubscribeScope,
	buildUnsubscribeUrl,
	resolveUnsubscribeScope,
} from './notification-unsubscribe';
import { slackService } from './slack';

export interface DeliverableNotification {
	category: NotificationCategory;
	title: string;
	body?: string;
	linkUrl?: string;
	ctaLabel?: string;
	payload?: Record<string, unknown>;
	projectId: string;
	isRead?: boolean;
	emailAttachments?: EmailAttachment[];
	emailBodyHtml?: string;
	table?: NotificationTable;
	emailOverride?: (recipient: NotificationRecipient, unsubscribeUrl?: string) => Promise<CreatedEmail>;
}

export interface DeliveryChannelOptions {
	/** When true, transport failures are rethrown instead of being swallowed by the channel. */
	propagateErrors?: boolean;
}

export interface NotificationChannelHandler {
	id: NotificationChannel;
	isEnabled(): boolean;
	deliver(
		recipient: NotificationRecipient,
		notification: DeliverableNotification,
		options?: DeliveryChannelOptions,
	): Promise<void>;
}

const inAppChannel: NotificationChannelHandler = {
	id: 'in_app',
	isEnabled: () => true,
	deliver: async (recipient, notification) => {
		if (await isChannelMuted(recipient.id, 'in_app', notification)) {
			return;
		}
		await notificationQueries.createNotification({
			userId: recipient.id,
			projectId: notification.projectId,
			category: notification.category,
			title: notification.title,
			body: notification.body ?? null,
			linkUrl: notification.linkUrl ?? null,
			payload: notification.payload ?? null,
			readAt: notification.isRead ? new Date() : null,
		});
	},
};

const emailChannel: NotificationChannelHandler = {
	id: 'email',
	isEnabled: () => emailService.isEnabled(),
	deliver: async (recipient, notification, options) => {
		if (await isChannelMuted(recipient.id, 'email', notification)) {
			return;
		}
		const scope = resolveUnsubscribeScope('email', notification.category, notification.payload);
		const unsubscribeUrl = scope ? buildUnsubscribeUrl(recipient.id, scope) : undefined;
		const sendOptions = { throwOnError: options?.propagateErrors };
		if (notification.emailOverride) {
			await emailService.sendEmail(
				recipient.email,
				await notification.emailOverride(recipient, unsubscribeUrl),
				sendOptions,
			);
			return;
		}
		await emailService.sendEmail(
			recipient.email,
			await buildNotificationEmail(
				recipient,
				notification.title,
				notification.body,
				toAbsoluteUrl(notification.linkUrl),
				notification.ctaLabel,
				notification.emailAttachments,
				unsubscribeUrl,
				notification.emailBodyHtml,
				notification.table,
			),
			sendOptions,
		);
	},
};

const slackChannel: NotificationChannelHandler = {
	id: 'slack',
	isEnabled: () => true,
	deliver: async (recipient, notification, options) => {
		if (!notification.projectId) {
			return;
		}
		if (await isChannelMuted(recipient.id, 'slack', notification)) {
			return;
		}
		const scope = resolveUnsubscribeScope('slack', notification.category, notification.payload);
		const url = toAbsoluteUrl(notification.linkUrl);
		const includeTitle = !notification.body || !notification.body.includes(notification.title);
		const lines: string[] = [];
		if (includeTitle) {
			lines.push(`*${notification.title}*`);
		}
		if (notification.body) {
			lines.push(notification.body);
		}
		if (notification.table) {
			lines.push('', toMarkdownTable(notification.table));
		}
		const text = lines.join('\n');
		const button = url ? { url, label: `Open in ${await getAppName()}` } : undefined;
		const unsubscribeUrl = scope ? buildUnsubscribeUrl(recipient.id, scope) : undefined;

		const files = (notification.emailAttachments ?? [])
			.filter(
				(attachment): attachment is typeof attachment & { content: Buffer } =>
					Buffer.isBuffer(attachment.content) && !attachment.cid,
			)
			.map((attachment) => ({
				filename: attachment.filename,
				content: attachment.content,
				title: attachment.filename,
			}));

		try {
			await slackService.sendDirectMessageByEmail(
				notification.projectId,
				recipient.email,
				text,
				files,
				button,
				unsubscribeUrl,
			);
		} catch (error) {
			logger.error(`Slack DM failed for ${recipient.email}: ${String(error)}`, {
				source: 'system',
				context: { projectId: notification.projectId },
			});
			if (options?.propagateErrors) {
				throw error;
			}
		}
	},
};

export const notificationChannels: NotificationChannelHandler[] = [inAppChannel, emailChannel, slackChannel];

async function isChannelMuted(
	userId: string,
	channel: NotificationChannel,
	notification: DeliverableNotification,
): Promise<boolean> {
	const isProblem = isProblemNotification(notification);
	if (channel === 'in_app' && (notification.category === 'request' || isProblem)) {
		return false;
	}
	const categoryScope = buildCategoryUnsubscribeScope(channel, isProblem ? 'story_health' : notification.category);
	if (await notificationUnsubscribeQueries.isUnsubscribed(userId, categoryScope)) {
		return true;
	}
	const scope = resolveUnsubscribeScope(channel, notification.category, notification.payload);
	return Boolean(
		scope && scope !== categoryScope && (await notificationUnsubscribeQueries.isUnsubscribed(userId, scope)),
	);
}

function toAbsoluteUrl(linkUrl?: string): string | undefined {
	if (!linkUrl) {
		return undefined;
	}
	if (linkUrl.startsWith('http://') || linkUrl.startsWith('https://')) {
		return linkUrl;
	}
	return `${env.BETTER_AUTH_URL.replace(/\/$/, '')}${linkUrl.startsWith('/') ? '' : '/'}${linkUrl}`;
}

/** Slack turns a Markdown table into a native table block. */
function toMarkdownTable({ headers, rows }: NotificationTable): string {
	return [headers, headers.map(() => '---'), ...rows]
		.map((cells) => `| ${cells.map(toMarkdownTableCell).join(' | ')} |`)
		.join('\n');
}

function toMarkdownTableCell(cell: string): string {
	return cell.replace(/\s+/g, ' ').replace(/\|/g, '\\|');
}
