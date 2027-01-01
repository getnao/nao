import type { ShareRole } from '@nao/shared/types';
import type { ReactElement } from 'react';
import { renderToString } from 'react-dom/server';

import { AccountExists } from '../components/email/account-exists';
import { BudgetLimitReached } from '../components/email/budget-limit-reached';
import { ForgotPassword } from '../components/email/forgot-password';
import { NotificationEmail } from '../components/email/notification-email';
import { ResetPassword } from '../components/email/reset-password';
import { SharedItemEmail } from '../components/email/shared-item-email';
import { TrialStarted } from '../components/email/trial-started';
import { UserAddedToProject } from '../components/email/user-added-to-project';
import { VerifyEmail } from '../components/email/verify-email';
import { Welcome } from '../components/email/welcome';
import { env } from '../env';
import type { CreatedEmail, EmailAttachment } from '../types/email';
import type { NotificationTable } from '../types/notification';
import { type EmailBranding, resolveEmailBranding } from './email-branding';
import { STORY_GUEST_CODE_TTL_MS } from './story-guest-token';

const DOCS_URL = 'https://docs.getnao.io';
const SLACK_URL = 'https://join.slack.com/t/naolabs/shared_invite/zt-4080jlm79-nm52x5nZhG2N1ben8zwpiQ';
const MS_PER_MINUTE = 60_000;
const MS_PER_DAY = 86_400_000;

export async function buildWelcomeEmail(user: { name: string }): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Welcome to ${branding.appName} Cloud`,
		Welcome({
			userName: user.name,
			appUrl: env.BETTER_AUTH_URL,
			docsUrl: DOCS_URL,
			slackUrl: SLACK_URL,
			branding,
		}),
		branding,
	);
}

export async function buildTrialStartedEmail(
	user: { name: string },
	creditAmountMicroUsd: number,
	trial: { startedAt: Date; endsAt: Date },
	userJoinCreditAmountMicroUsd?: number,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Your ${branding.appName} Cloud trial and credits are ready`,
		TrialStarted({
			userName: user.name,
			appUrl: env.BETTER_AUTH_URL,
			docsUrl: DOCS_URL,
			slackUrl: SLACK_URL,
			creditAmount: formatCreditAmount(creditAmountMicroUsd),
			userJoinCreditAmount:
				userJoinCreditAmountMicroUsd === undefined
					? undefined
					: formatCreditAmount(userJoinCreditAmountMicroUsd),
			trialDays: Math.round((trial.endsAt.getTime() - trial.startedAt.getTime()) / MS_PER_DAY),
			trialEndDate: new Intl.DateTimeFormat('en-US', { dateStyle: 'long', timeZone: 'UTC' }).format(trial.endsAt),
			branding,
		}),
		branding,
	);
}

export async function buildStoryGuestInviteEmail(
	guest: { email: string },
	share: { sharerName: string; itemTitle: string; itemUrl: string },
): Promise<CreatedEmail> {
	return buildSharedItemEmail({ name: guestName(guest.email) }, { ...share, itemLabel: 'story' });
}

export async function buildStoryGuestCodeEmail(guest: { email: string }, code: string): Promise<CreatedEmail> {
	return buildNotificationEmail(
		{ name: guestName(guest.email) },
		`Your verification code is ${code}`,
		`It expires in ${STORY_GUEST_CODE_TTL_MS / MS_PER_MINUTE} minutes. If you did not ask for this, you can ignore this email.`,
	);
}

export async function buildSharedItemEmail(
	user: { name: string },
	share: { sharerName: string; itemLabel: string; itemTitle: string; itemUrl: string; role?: ShareRole },
	unsubscribeUrl?: string,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	const rights = share.role === 'editor' ? ' with edit rights' : '';
	return createEmail(
		`${share.sharerName} shared "${share.itemTitle}" with you${rights} on ${branding.appName}`,
		SharedItemEmail({ userName: user.name, ...share, unsubscribeUrl, branding }),
		branding,
	);
}

export async function buildUserAddedEmail(
	user: { name: string; email: string },
	teamName: string,
	teamLabel: 'project' | 'organization',
	temporaryPassword?: string,
	invitedBy?: string,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`You've been added to ${teamName} on ${branding.appName}`,
		UserAddedToProject({
			userName: user.name,
			teamName,
			teamLabel,
			loginUrl: env.BETTER_AUTH_URL,
			to: user.email,
			temporaryPassword,
			invitedBy,
			branding,
		}),
		branding,
	);
}

export async function buildForgotPasswordEmail(user: { name: string }, resetUrl: string): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Reset your password on ${branding.appName}`,
		ForgotPassword({ userName: user.name, resetUrl, branding }),
		branding,
	);
}

export async function buildVerifyEmail(user: { name: string }, verificationUrl: string): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Verify your email on ${branding.appName}`,
		VerifyEmail({ userName: user.name, verificationUrl, branding }),
		branding,
	);
}

export async function buildAccountExistsEmail(user: { name: string }, loginUrl: string): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`You already have an account on ${branding.appName}`,
		AccountExists({ userName: user.name, loginUrl, branding }),
		branding,
	);
}

export async function buildResetPasswordEmail(
	user: { name: string },
	projectName: string,
	temporaryPassword: string,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Your password on the project ${projectName} has been reset on ${branding.appName}`,
		ResetPassword({ userName: user.name, temporaryPassword, loginUrl: env.BETTER_AUTH_URL, projectName, branding }),
		branding,
	);
}

export async function buildNotificationEmail(
	user: { name: string },
	title: string,
	body?: string,
	linkUrl?: string,
	ctaLabel?: string,
	attachments?: EmailAttachment[],
	unsubscribeUrl?: string,
	bodyHtml?: string,
	table?: NotificationTable,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`${title} — ${branding.appName}`,
		NotificationEmail({
			userName: user.name,
			title,
			body,
			bodyHtml,
			table,
			linkUrl,
			ctaLabel,
			unsubscribeUrl,
			branding,
		}),
		branding,
		attachments ?? [],
	);
}

export async function buildBudgetLimitReachedEmail(
	user: { name: string },
	providerLabel: string,
	limitUsd: number,
	currentSpendUsd: number,
	period: string,
	resetLabel: string,
	unsubscribeUrl?: string,
): Promise<CreatedEmail> {
	const branding = await resolveEmailBranding();
	return createEmail(
		`Budget limit reached for ${providerLabel} on ${branding.appName}`,
		BudgetLimitReached({
			userName: user.name,
			providerLabel,
			limitUsd,
			currentSpendUsd,
			period,
			resetLabel,
			unsubscribeUrl,
			branding,
		}),
		branding,
	);
}

export function buildWorkspaceCleanupEmail(
	user: { name: string },
	notice: { organizationName: string; deadline: Date | null; keepWorkspaceUrl: string },
): Promise<CreatedEmail> {
	const deadline = notice.deadline
		? `on ${new Intl.DateTimeFormat('en-US', {
				dateStyle: 'long',
				timeStyle: 'long',
				timeZone: 'UTC',
			}).format(notice.deadline)}`
		: 'five days after this warning is sent';

	return buildNotificationEmail(
		user,
		'Keep your nao workspace',
		`No one in your organization has sent a message in nao in the past 30 days.\nTo protect your organization’s data and credentials, we deactivate inactive workspaces.\nYour workspace “${notice.organizationName}” is scheduled to be deactivated ${deadline}. We’ll remove saved environment variables, sandbox secrets, and workspace credentials, and revoke API keys and project MCP sessions. Workspace content and story sharing settings won’t be deleted. To keep your workspace and its settings, sign in and confirm before the deadline. Only one organization admin needs to confirm.`,
		notice.keepWorkspaceUrl,
		'Keep my workspace',
	);
}

function createEmail(
	subject: string,
	element: ReactElement,
	branding: EmailBranding,
	extraAttachments: EmailAttachment[] = [],
): CreatedEmail {
	const html = `<!DOCTYPE html>${renderToString(element)}`;
	const attachments = [...(branding.logo ? [branding.logo] : []), ...extraAttachments];
	return attachments.length > 0 ? { subject, html, attachments } : { subject, html };
}

function guestName(email: string): string {
	return email.split('@')[0] || email;
}

function formatCreditAmount(amountMicroUsd: number): string {
	return new Intl.NumberFormat('en-US', {
		style: 'currency',
		currency: 'USD',
		minimumFractionDigits: amountMicroUsd % 1_000_000 === 0 ? 0 : 2,
		maximumFractionDigits: 2,
	}).format(amountMicroUsd / 1_000_000);
}
