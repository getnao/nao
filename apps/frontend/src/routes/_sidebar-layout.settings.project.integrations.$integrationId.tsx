import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { ChevronLeft, CircleAlert } from 'lucide-react';
import { useEffect, useState } from 'react';

import type { IntegrationId } from '@/lib/settings-search-params';
import { DiscordConfigSection } from '@/components/settings/discord-config-section';
import { IntegrationStatusBadge } from '@/components/settings/integration-card';
import {
	integrations,
	SLACK_OAUTH_CONNECTED_STORAGE_KEY,
	useIntegrationStatuses,
} from '@/components/settings/integrations';
import { LinkingCodesCard } from '@/components/settings/linking-code-section';
import { MattermostConfigSection } from '@/components/settings/mattermost-config-section';
import { SlackConfigSection } from '@/components/settings/slack-config-section';
import { TeamsConfigSection } from '@/components/settings/teams-config-section';
import { TelegramConfigSection } from '@/components/settings/telegram-config-section';
import { WhatsappConfigSection } from '@/components/settings/whatsapp-config-section';
import { usePermissions } from '@/hooks/use-permissions';
import { setActiveProjectId } from '@/lib/active-project';
import { isIntegrationId } from '@/lib/settings-search-params';

export const Route = createFileRoute('/_sidebar-layout/settings/project/integrations/$integrationId')({
	beforeLoad: ({ params }) => {
		if (params.integrationId === 'nao-mcp') {
			throw redirect({
				to: '/settings/project/integrations',
				search: { tab: 'nao-mcp' },
			});
		}

		if (!isIntegrationId(params.integrationId)) {
			throw redirect({
				to: '/settings/project/integrations',
				search: { tab: 'integrations' },
			});
		}
	},
	component: IntegrationDetailPage,
});

function IntegrationDetailPage() {
	const { integrationId } = Route.useParams();
	const navigate = Route.useNavigate();
	const integrationStatuses = useIntegrationStatuses();
	const { isAdmin } = usePermissions();
	const [slackOAuthError, setSlackOAuthError] = useState<string | null>(null);

	useEffect(() => {
		if (integrationId !== 'slack') {
			return;
		}

		const handleConnected = (event: StorageEvent) => {
			if (event.key === SLACK_OAUTH_CONNECTED_STORAGE_KEY) {
				setSlackOAuthError(null);
			}
		};

		window.addEventListener('storage', handleConnected);

		const callbackUrl = new URL(window.location.href);
		const result = callbackUrl.searchParams.get('slack');
		const projectId = callbackUrl.searchParams.get('projectId');

		if (result) {
			callbackUrl.searchParams.delete('slack');
			callbackUrl.searchParams.delete('projectId');
			window.history.replaceState(null, '', callbackUrl);

			if (result === 'connected' && projectId) {
				setActiveProjectId(projectId);
				localStorage.setItem(
					SLACK_OAUTH_CONNECTED_STORAGE_KEY,
					JSON.stringify({ projectId, connectedAt: Date.now() }),
				);
				window.close();
			} else {
				const messages: Record<string, string> = {
					unauthorized: 'Please sign in to nao and try connecting Slack again.',
					two_factor_required: 'Set up two-factor authentication before connecting Slack.',
					missing_project: 'No project was selected for this Slack connection.',
					forbidden: 'Only project administrators can connect Slack.',
					manual_connection_exists:
						'Disconnect the existing manual Slack connection before connecting with OAuth.',
					project_already_connected:
						'This nao project is already connected to another Slack workspace. Disconnect it before connecting a different workspace.',
					workspace_already_connected: 'This Slack workspace is already connected to another nao project.',
					error: 'Slack could not be connected. Authorization may have expired, been denied, or the workspace may already be connected.',
				};

				setSlackOAuthError(messages[result] ?? 'Slack could not be connected. Please try again.');
			}
		}

		return () => window.removeEventListener('storage', handleConnected);
	}, [integrationId]);

	const handleCancelSetup = () => {
		void navigate({
			to: '/settings/project/integrations',
			search: { tab: 'integrations' },
		});
	};

	if (!isIntegrationId(integrationId)) {
		return null;
	}

	const integration = integrations.find((candidate) => candidate.id === integrationId);
	if (!integration) {
		return null;
	}

	const status = integrationStatuses[integrationId];
	const Icon = integration.icon;

	return (
		<div className='flex flex-col gap-6'>
			<Link
				to='/settings/project/integrations'
				search={{ tab: 'integrations' }}
				className='inline-flex w-fit items-center gap-1 text-sm text-muted-foreground transition-colors hover:text-foreground'
			>
				<ChevronLeft className='size-3.5' />
				Integrations & MCP
			</Link>
			<div className='flex items-center gap-3'>
				<Icon className='size-8 shrink-0' />
				<div className='flex flex-wrap items-center gap-2'>
					<h2 className='text-lg font-semibold text-foreground'>{integration.name}</h2>
					<IntegrationStatusBadge connected={status.connected} />
				</div>
			</div>
			{slackOAuthError && (
				<div
					role='alert'
					className='flex items-start gap-2 rounded-lg border border-destructive/30 bg-destructive/5 px-3 py-2 text-sm text-destructive'
				>
					<CircleAlert className='mt-0.5 size-4 shrink-0' />
					<span>{slackOAuthError}</span>
				</div>
			)}
			<IntegrationConfiguration
				integrationId={integrationId}
				isAdmin={isAdmin}
				onCancelSetup={handleCancelSetup}
			/>
		</div>
	);
}

function IntegrationConfiguration({
	integrationId,
	isAdmin,
	onCancelSetup,
}: {
	integrationId: IntegrationId;
	isAdmin: boolean;
	onCancelSetup: () => void;
}) {
	if (integrationId === 'slack') {
		return <SlackConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />;
	}

	if (integrationId === 'teams') {
		return <TeamsConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />;
	}

	if (integrationId === 'telegram') {
		return (
			<div className='flex flex-col gap-6'>
				<TelegramConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />
				<LinkingCodesCard provider='telegram' />
			</div>
		);
	}

	if (integrationId === 'mattermost') {
		return (
			<div className='flex flex-col gap-6'>
				<MattermostConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />
				<LinkingCodesCard provider='mattermost' />
			</div>
		);
	}

	if (integrationId === 'discord') {
		return (
			<div className='flex flex-col gap-6'>
				<DiscordConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />
				<LinkingCodesCard provider='discord' />
			</div>
		);
	}

	if (integrationId === 'whatsapp') {
		return (
			<div className='flex flex-col gap-6'>
				<WhatsappConfigSection isAdmin={isAdmin} onCancelSetup={onCancelSetup} />
				<LinkingCodesCard provider='whatsapp' />
			</div>
		);
	}

	return null;
}
