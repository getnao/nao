import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ExternalLink, Pencil, Trash2 } from 'lucide-react';
import { DiscordForm } from './discord-form';
import type { DiscordFormValues } from './discord-form';
import { Button } from '@/components/ui/button';
import { CopyableUrl } from '@/components/ui/copyable-url';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { LlmProviderIcon } from '@/components/ui/llm-provider-icon';
import { SettingsCard } from '@/components/ui/settings-card';
import { llmModelValue } from '@/lib/llm-model';
import { trpc } from '@/main';

/** View channels, send messages (and in threads), create public threads, embed links, attach files, read history, add reactions. */
const DISCORD_BOT_PERMISSIONS = '309237763136';

interface DiscordConfigSectionProps {
	isAdmin: boolean;
	onCancelSetup: () => void;
}

export function DiscordConfigSection({ isAdmin, onCancelSetup }: DiscordConfigSectionProps) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const discordConfig = useQuery(trpc.project.getDiscordConfig.queryOptions());
	const { data: availableModels } = useQuery(trpc.project.listAvailableTranscribeModels.queryOptions());

	const [isEditing, setIsEditing] = useState(false);
	type AvailableModel = NonNullable<typeof availableModels>[number];
	const [selectedModel, setSelectedModel] = useState<AvailableModel | null>(null);

	const projectConfig = discordConfig.data?.projectConfig;
	const webhookUrl = discordConfig.data?.webhookUrl ?? '';

	useEffect(() => {
		if (!availableModels || availableModels.length === 0) {
			return;
		}
		const persisted = projectConfig?.modelSelection;
		const match =
			persisted &&
			availableModels.find(
				(model) =>
					model.provider === persisted.provider &&
					model.modelId === persisted.modelId &&
					(!persisted.llmConfigId || model.llmConfigId === persisted.llmConfigId),
			);
		setSelectedModel(match || availableModels[0]);
	}, [availableModels, projectConfig]);

	const upsertDiscordConfig = useMutation(trpc.project.upsertDiscordConfig.mutationOptions());
	const updateDiscordModel = useMutation(trpc.project.updateDiscordModelConfig.mutationOptions());
	const deleteDiscordConfig = useMutation(trpc.project.deleteDiscordConfig.mutationOptions());

	const handleSubmit = async (values: DiscordFormValues) => {
		await upsertDiscordConfig.mutateAsync({
			botToken: values.botToken,
			applicationId: values.applicationId,
			publicKey: values.publicKey,
			mentionRoleIds: parseIdList(values.mentionRoleIds),
			respondToChannelIds: parseIdList(values.respondToChannelIds),
			fallbackUserEmail: values.fallbackUserEmail.trim() || undefined,
			hideAnswerLink: values.hideAnswerLink,
			modelProvider: selectedModel?.provider,
			modelId: selectedModel?.modelId,
			llmConfigId: selectedModel?.llmConfigId,
		});
		queryClient.invalidateQueries(trpc.project.getDiscordConfig.queryOptions());
		setIsEditing(false);
	};

	const handleDelete = async () => {
		await deleteDiscordConfig.mutateAsync();
		queryClient.invalidateQueries(trpc.project.getDiscordConfig.queryOptions());
	};

	const handleCancel = () => {
		if (projectConfig) {
			setIsEditing(false);
			return;
		}
		onCancelSetup();
	};

	const handleStartEditing = () => {
		const persisted = projectConfig?.modelSelection;
		const match =
			persisted &&
			availableModels?.find(
				(model) =>
					model.provider === persisted.provider &&
					model.modelId === persisted.modelId &&
					(!persisted.llmConfigId || model.llmConfigId === persisted.llmConfigId),
			);
		setSelectedModel(match || (availableModels?.[0] ?? null));
		setIsEditing(true);
	};

	const handleModelChange = async (value: string) => {
		const model = availableModels?.find((candidate) => llmModelValue(candidate) === value);
		if (!model) {
			return;
		}
		await updateDiscordModel.mutateAsync({
			modelProvider: model.provider,
			modelId: model.modelId,
			llmConfigId: model.llmConfigId,
		});
		setSelectedModel(model);
		queryClient.invalidateQueries(trpc.project.getDiscordConfig.queryOptions());
	};

	if (!isAdmin) {
		return (
			<SettingsCard title={t("Connection")} description={t("Your Discord bot credentials")}>
				{projectConfig ? (
					<DiscordConnectionDetails
						applicationId={projectConfig.applicationId}
						publicKey={projectConfig.publicKey}
						botTokenPreview={projectConfig.botTokenPreview}
						mentionRoleIds={projectConfig.mentionRoleIds}
						respondToChannelIds={projectConfig.respondToChannelIds}
					/>
				) : (
					<p className='text-sm text-muted-foreground'><LocalizedText text={"No Discord integration configured. Contact an admin to set it up."} /></p>
				)}
			</SettingsCard>
		);
	}

	if (isEditing || !projectConfig) {
		return (
			<DiscordForm
				hasProjectConfig={Boolean(projectConfig)}
				initialApplicationId={projectConfig?.applicationId ?? ''}
				initialPublicKey={projectConfig?.publicKey ?? ''}
				initialMentionRoleIds={(projectConfig?.mentionRoleIds ?? []).join(', ')}
				initialRespondToChannelIds={(projectConfig?.respondToChannelIds ?? []).join(', ')}
				initialFallbackUserEmail={projectConfig?.fallbackUserEmail ?? ''}
				initialHideAnswerLink={projectConfig?.hideAnswerLink ?? false}
				onSubmit={handleSubmit}
				onCancel={handleCancel}
				isPending={upsertDiscordConfig.isPending}
			/>
		);
	}

	const hasMultipleModels = Boolean(availableModels && availableModels.length > 1);
	const inviteUrl = buildDiscordInviteUrl(projectConfig.applicationId);

	return (
		<div className='flex flex-col gap-6'>
			<SettingsCard title={t("Connection")} description={t("Your Discord bot credentials")}>
				<div className='flex items-center gap-4'>
					<div className='flex-1'>
						<DiscordConnectionDetails
							applicationId={projectConfig.applicationId}
							publicKey={projectConfig.publicKey}
							botTokenPreview={projectConfig.botTokenPreview}
							mentionRoleIds={projectConfig.mentionRoleIds}
							respondToChannelIds={projectConfig.respondToChannelIds}
						/>
					</div>
					<div className='flex gap-1'>
						<Button
							variant='ghost'
							size='icon-sm'
							aria-label={t("Edit Discord configuration")}
							onClick={handleStartEditing}
						>
							<Pencil className='size-3 text-muted-foreground' />
						</Button>
						<Button
							variant='ghost'
							size='icon-sm'
							aria-label={t("Delete Discord configuration")}
							onClick={handleDelete}
							disabled={deleteDiscordConfig.isPending}
						>
							<Trash2 className='size-4 text-destructive' />
						</Button>
					</div>
				</div>
			</SettingsCard>

			<SettingsCard
				title={t("Add to your server")}
				description={t("Invite the bot to a Discord server you manage, then mention it or send it a direct message")}
			>
				<div className='flex flex-col gap-3'>
					<Button asChild variant='secondary' className='w-fit'>
						<a href={inviteUrl} target='_blank' rel='noreferrer'>
							<ExternalLink className='size-4' /><LocalizedText text={"Add to Discord"} /></a>
					</Button>
					<CopyableUrl url={inviteUrl} />
				</div>
			</SettingsCard>

			{webhookUrl && (
				<SettingsCard
					title={t("Interactions Endpoint URL")}
					description={t("Set this URL in your Discord application general information to enable the Stop button")}
				>
					<CopyableUrl url={webhookUrl} />
				</SettingsCard>
			)}

			<SettingsCard title={t("Settings")} description={t("Configure how the Discord bot behaves")}>
				<div className='grid gap-2'>
					<label className='text-sm font-medium text-foreground'><LocalizedText text={"Model"} /></label>
					<p className='text-xs text-muted-foreground'><LocalizedText text={"The model used to answer questions asked in Discord."} /></p>
					{hasMultipleModels ? (
						<Select
							value={selectedModel ? llmModelValue(selectedModel) : undefined}
							onValueChange={handleModelChange}
							disabled={updateDiscordModel.isPending}
						>
							<SelectTrigger className='w-full' aria-label={t("Model")}>
								<SelectValue>
									{selectedModel && (
										<div className='flex items-center gap-2'>
											<LlmProviderIcon
												provider={selectedModel.provider}
												baseUrl={selectedModel.baseUrl}
												className='size-4'
											/>
											{selectedModel.name}
											{selectedModel.llmConfigName && (
												<span className='text-muted-foreground'>
													{selectedModel.llmConfigName}
												</span>
											)}
										</div>
									)}
								</SelectValue>
							</SelectTrigger>
							<SelectContent>
								{availableModels?.map((model) => (
									<SelectItem key={llmModelValue(model)} value={llmModelValue(model)}>
										<LlmProviderIcon
											provider={model.provider}
											baseUrl={model.baseUrl}
											className='size-4'
										/>
										{model.name}
										{model.llmConfigName && (
											<span className='text-muted-foreground'>{model.llmConfigName}</span>
										)}
									</SelectItem>
								))}
							</SelectContent>
						</Select>
					) : (
						selectedModel && (
							<div className='flex items-center gap-2 text-sm text-muted-foreground'>
								<LlmProviderIcon
									provider={selectedModel.provider}
									baseUrl={selectedModel.baseUrl}
									className='size-4'
								/>
								<span>{selectedModel.name}</span>
								{selectedModel.llmConfigName && <span>{selectedModel.llmConfigName}</span>}
							</div>
						)
					)}
				</div>
			</SettingsCard>
		</div>
	);
}

function DiscordConnectionDetails({
	applicationId,
	publicKey,
	botTokenPreview,
	mentionRoleIds,
	respondToChannelIds,
}: {
	applicationId: string;
	publicKey: string;
	botTokenPreview: string;
	mentionRoleIds: string[];
	respondToChannelIds: string[];
}) {
	return (
		<div className='grid gap-1'>
			<span className='text-sm font-medium text-foreground'><LocalizedText text={"Discord Bot"} /></span>
			<span className='text-xs font-mono text-muted-foreground'><LocalizedText text={"Application ID: "} />{applicationId}</span>
			<span className='text-xs font-mono text-muted-foreground'><LocalizedText text={"Public key: "} />{publicKey}</span>
			<span className='text-xs font-mono text-muted-foreground'><LocalizedText text={"Bot token: "} />{botTokenPreview}</span>
			<span className='text-xs text-muted-foreground'><LocalizedText text={"Trigger roles: "} />{mentionRoleIds.length > 0 ? mentionRoleIds.join(', ') : <LocalizedText text={"Any"} />}
			</span>
			<span className='text-xs text-muted-foreground'><LocalizedText text={"Respond to channels: "} />{respondToChannelIds.length > 0 ? respondToChannelIds.join(', ') : <LocalizedText text={"All"} />}
			</span>
		</div>
	);
}

function buildDiscordInviteUrl(applicationId: string): string {
	const params = new URLSearchParams({
		client_id: applicationId,
		scope: 'bot',
		permissions: DISCORD_BOT_PERMISSIONS,
	});
	return `https://discord.com/oauth2/authorize?${params.toString()}`;
}

function parseIdList(value: string): string[] {
	return value
		.split(',')
		.map((id) => id.trim())
		.filter(Boolean);
}
