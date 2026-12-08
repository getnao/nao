import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useState } from 'react';
import { useForm } from '@tanstack/react-form';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ErrorMessage } from '@/components/ui/error-message';
import { Input } from '@/components/ui/input';
import { getSubmitErrorMessage, PasswordField } from '@/components/ui/form-fields';
import { cn } from '@/lib/utils';

export type SlackTransportMode = 'webhook' | 'socket';

export interface SlackFormProps {
	webhookUrl: string;
	hasProjectConfig: boolean;
	onSubmit: (values: {
		botToken: string;
		signingSecret: string;
		appToken: string;
		transportMode: SlackTransportMode;
	}) => Promise<void>;
	onCancel: () => void;
	isPending: boolean;
}

function buildSlackManifest(webhookUrl: string, mentionName: string, transportMode: SlackTransportMode) {
	const name = mentionName.trim() || 'nao';
	const isSocket = transportMode === 'socket';
	return {
		display_information: {
			name,
			description: 'Analytics agent for data queries',
			background_color: '#522bff',
		},
		features: {
			app_home: {
				messages_tab_enabled: true,
				messages_tab_read_only_enabled: false,
			},
			bot_user: {
				display_name: name,
				always_online: true,
			},
			slash_commands: [
				{
					command: '/new',
					description: 'Start a fresh conversation with nao',
					should_escape: false,
					...(isSocket ? {} : { url: webhookUrl }),
				},
			],
		},
		oauth_config: {
			scopes: {
				bot: [
					'channels:history',
					'channels:join',
					'channels:read',
					'commands',
					'groups:history',
					'groups:read',
					'im:history',
					'im:read',
					'im:write',
					'mpim:history',
					'mpim:read',
					'reactions:read',
					'reactions:write',
					'app_mentions:read',
					'users:read',
					'users:read.email',
					'chat:write',
					'chat:write.public',
					'files:write',
				],
			},
		},
		settings: {
			event_subscriptions: {
				...(isSocket ? {} : { request_url: webhookUrl }),
				bot_events: ['app_mention', 'message.channels', 'message.groups', 'message.im', 'message.mpim'],
			},
			interactivity: {
				is_enabled: true,
				...(isSocket ? {} : { request_url: webhookUrl }),
			},
			org_deploy_enabled: false,
			socket_mode_enabled: isSocket,
			token_rotation_enabled: false,
		},
	};
}

function buildManifestUrl(webhookUrl: string, mentionName: string, transportMode: SlackTransportMode): string {
	const manifest = buildSlackManifest(webhookUrl, mentionName, transportMode);
	return `https://api.slack.com/apps?new_app=1&manifest_json=${encodeURIComponent(JSON.stringify(manifest))}`;
}

export function SlackForm({ webhookUrl, hasProjectConfig, onSubmit, onCancel, isPending }: SlackFormProps) {
	const { t } = useLocale();
	const [mentionName, setMentionName] = useState('nao');
	const [transportMode, setTransportMode] = useState<SlackTransportMode>('webhook');
	const [submitError, setSubmitError] = useState<string>();

	const form = useForm({
		defaultValues: { botToken: '', signingSecret: '', appToken: '' },
		onSubmit: async ({ value }) => {
			setSubmitError(undefined);
			try {
				await onSubmit({ ...value, transportMode });
				form.reset();
			} catch (error) {
				setSubmitError(getSubmitErrorMessage(error, 'Failed to save integration.'));
			}
		},
	});

	const isSocket = transportMode === 'socket';
	const handleCancel = () => {
		setSubmitError(undefined);
		onCancel();
	};
	const manifestUrl = isSocket
		? buildManifestUrl('', mentionName, transportMode)
		: webhookUrl
			? buildManifestUrl(webhookUrl, mentionName, transportMode)
			: '';

	return (
		<div className='flex flex-col gap-4 p-4 rounded-xl border border-border bg-background'>
			<form
				onSubmit={(e) => {
					e.preventDefault();
					form.handleSubmit();
				}}
				className='flex flex-col gap-4'
			>
				<span className='text-sm font-medium text-foreground'><LocalizedText text={"Slack"} /></span>
				<p className='text-[11px] text-muted-foreground leading-relaxed'>
					<a
						href='https://docs.getnao.io/nao-agent/chat/slack'
						target='_blank'
						rel='noopener noreferrer'
						className='inline-flex items-center gap-1 underline hover:text-foreground'
					><LocalizedText text={"See how to set up the Slack integration"} /><ExternalLink className='size-3' />
					</a>
				</p>

				{/* Transport mode */}
				<div className='grid gap-2'>
					<label className='text-xs font-medium text-foreground'><LocalizedText text={"Transport mode"} /></label>
					<div className='inline-flex rounded-md border border-input bg-background p-0.5 w-fit'>
						<button
							type='button'
							onClick={() => setTransportMode('webhook')}
							className={cn(
								'px-3 py-1 text-xs rounded-sm transition-colors',
								transportMode === 'webhook'
									? 'bg-brand-gradient text-[oklch(1_0_0)]'
									: 'text-muted-foreground hover:text-foreground',
							)}
						><LocalizedText text={"Webhook"} /></button>
						<button
							type='button'
							onClick={() => setTransportMode('socket')}
							className={cn(
								'px-3 py-1 text-xs rounded-sm transition-colors',
								transportMode === 'socket'
									? 'bg-brand-gradient text-[oklch(1_0_0)]'
									: 'text-muted-foreground hover:text-foreground',
							)}
						><LocalizedText text={"Socket Mode"} /></button>
					</div>
					<p className='text-[11px] text-muted-foreground leading-relaxed'>
						{isSocket
							? <LocalizedText text={"Socket Mode opens an outbound WebSocket to Slack — use this when nao runs in a private VPC or air-gapped environment."} />
							: <LocalizedText text={"Webhook mode (default) requires nao to be reachable from the internet."} />}
					</p>
				</div>

				{/* Mention name */}
				<div className='grid gap-2'>
					<label htmlFor='mention-name' className='text-xs font-medium text-foreground'><LocalizedText text={"Bot mention name"} /></label>
					<Input
						id='mention-name'
						type='text'
						value={mentionName}
						onChange={(e) => setMentionName(e.target.value)}
						placeholder={t("nao")}
						className='text-xs h-8'
					/>
					<p className='text-[11px] text-muted-foreground'><LocalizedText text={"The name users will use to mention the bot (e.g. @nao)."} /></p>
				</div>

				{/* Step 2 */}
				<div className='grid gap-2'>
					<Button type='button' size='sm' variant='outline' disabled={!manifestUrl} asChild>
						<a href={manifestUrl || undefined} target='_blank' rel='noopener noreferrer'>
							<ExternalLink className='size-3.5 mr-1.5' /><LocalizedText text={"Create Slack App"} /></a>
					</Button>
					<p className='text-[11px] text-muted-foreground leading-relaxed'><LocalizedText text={"The manifest includes a "} /><code><LocalizedText text={"/new"} /></code><LocalizedText text={" slash command so users can start a fresh chat in private conversation at any time."} /></p>
				</div>

				{/* Step 3 */}
				<div className='grid gap-3'>
					<p className='text-xs font-medium text-foreground'><LocalizedText text={"3. Enter your app credentials"} /></p>
					{isSocket ? (
						<>
							<p className='text-[11px] text-muted-foreground leading-relaxed'><LocalizedText text={"After creating the app, install it. Then find the "} /><strong><LocalizedText text={"Bot User OAuth Token"} /></strong>{' '}<LocalizedText text={"under "} /><strong><LocalizedText text={"OAuth & Permissions"} /></strong><LocalizedText text={", and generate an"} />{' '}
								<strong><LocalizedText text={"App-Level Token"} /></strong><LocalizedText text={" with the "} /><code><LocalizedText text={"connections:write"} /></code><LocalizedText text={" scope under"} />{' '}
								<strong><LocalizedText text={"Basic Information"} /></strong>.
							</p>
							<PasswordField
								form={form}
								name='appToken'
								label={t("App-Level Token")}
								placeholder={t("xapp-...")}
								required
							/>
							<PasswordField
								form={form}
								name='botToken'
								label={t("Bot Token")}
								placeholder={t("xoxb-...")}
								required
							/>
						</>
					) : (
						<>
							<p className='text-[11px] text-muted-foreground leading-relaxed'><LocalizedText text={"After creating the app, install it. Then find these in your Slack App settings under"} />{' '}
								<strong><LocalizedText text={"OAuth & Permissions"} /></strong><LocalizedText text={" (Bot Token) and"} />{' '}
								<strong><LocalizedText text={"Basic Information"} /></strong><LocalizedText text={" (Signing Secret)."} /></p>
							<PasswordField
								form={form}
								name='signingSecret'
								label={t("Signing Secret")}
								placeholder={t("Enter your Slack signing secret")}
								required
							/>
							<PasswordField
								form={form}
								name='botToken'
								label={t("Bot Token")}
								placeholder={t("xoxb-...")}
								required
							/>
						</>
					)}
				</div>

				{submitError && <ErrorMessage message={submitError} />}

				<div className='flex justify-end gap-2 pt-2'>
					<Button variant='ghost' size='sm' type='button' onClick={handleCancel}><LocalizedText text={"Cancel"} /></Button>
					<form.Subscribe selector={(state) => [state.canSubmit, state.values] as const}>
						{([canSubmit, values]) => (
							<Button
								size='sm'
								type='submit'
								variant='primary-gradient'
								disabled={!canSubmit || !hasRequiredSlackValues(values, transportMode) || isPending}
							>
								{hasProjectConfig ? <LocalizedText text={"Update"} /> : <LocalizedText text={"Save"} />}
							</Button>
						)}
					</form.Subscribe>
				</div>
			</form>
		</div>
	);
}

function hasRequiredSlackValues(
	values: { botToken: string; signingSecret: string; appToken: string },
	transportMode: SlackTransportMode,
): boolean {
	const modeToken = transportMode === 'socket' ? values.appToken : values.signingSecret;
	return Boolean(values.botToken.trim() && modeToken.trim());
}
