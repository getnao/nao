import { getDefaultModelId, getProviderAuth } from '@nao/backend/provider-meta';
import { providerKind, providerLabel, providerLabels } from '@nao/shared/types';
import { Link } from '@tanstack/react-router';
import { Pencil, Trash2, TriangleAlert } from 'lucide-react';

import { LlmProviderIcon } from '../ui/llm-provider-icon';
import type { ReactNode } from 'react';
import type { LlmProvider } from '@nao/shared/types';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';

interface ProviderCardProps {
	provider: LlmProvider;
	configId?: string;
	name?: string;
	apiKeyPreview?: string | null;
	credentialPreviews?: Record<string, string> | null;
	baseUrl?: string | null;
	envBaseUrl?: string;
	enabledModels?: string[] | null;
	status?: string;
	linkStatusToWallet?: boolean;
	/** Where this provider comes from, e.g. `ENV` or `nao_config.yaml`. */
	badges?: string[];
	isAdmin: boolean;
	isFormActive: boolean;
	onEdit?: () => void;
	onDelete?: () => void;
	isDeleting?: boolean;
	getModelDisplayName: (provider: LlmProvider, modelId: string, configId?: string) => string;
}

export function ProviderCard({
	provider,
	configId,
	name,
	apiKeyPreview,
	credentialPreviews,
	baseUrl,
	envBaseUrl,
	enabledModels,
	status,
	linkStatusToWallet = false,
	badges = [],
	isAdmin,
	isFormActive,
	onEdit,
	onDelete,
	isDeleting,
	getModelDisplayName,
}: ProviderCardProps) {
	const title = name ?? providerLabel(provider);
	const kindLabel = providerLabels[providerKind(provider)];

	return (
		<div className='flex items-start gap-3 p-4'>
			<ProviderIconTile provider={provider} baseUrl={baseUrl || envBaseUrl} />
			<div className='flex min-w-0 flex-1 flex-col gap-2.5'>
				<div className='flex items-start justify-between gap-4'>
					<div className='grid min-w-0 gap-0.5'>
						<div className='flex flex-wrap items-center gap-1.5'>
							<span className='text-sm font-medium text-foreground'>{title}</span>
							{kindLabel !== title && <span className='text-xs text-muted-foreground'>{kindLabel}</span>}
							{badges.map((badge) => (
								<Badge
									key={badge}
									variant='outline'
									className='px-1.5 py-0 text-[10px] font-medium text-muted-foreground'
								>
									{badge}
								</Badge>
							))}
						</div>
						<ProviderDetails
							provider={provider}
							apiKeyPreview={apiKeyPreview}
							credentialPreviews={credentialPreviews}
							baseUrl={baseUrl || envBaseUrl}
							status={status}
							linkStatusToWallet={linkStatusToWallet}
						/>
					</div>
					{isAdmin && (onEdit || onDelete) && (
						<div className='flex shrink-0 items-center gap-0.5'>
							{onEdit && (
								<Button
									variant='ghost-muted'
									size='icon-sm'
									onClick={onEdit}
									disabled={isFormActive}
									aria-label={`Edit ${title}`}
								>
									<Pencil />
								</Button>
							)}
							{onDelete && (
								<Button
									variant='ghost-muted'
									size='icon-sm'
									onClick={onDelete}
									disabled={isDeleting || isFormActive}
									aria-label={`Deactivate ${title}`}
									className='hover:bg-destructive/10 hover:text-destructive'
								>
									<Trash2 />
								</Button>
							)}
						</div>
					)}
				</div>
				<ProviderModels
					provider={provider}
					configId={configId}
					enabledModels={enabledModels}
					getModelDisplayName={getModelDisplayName}
				/>
			</div>
		</div>
	);
}

export function ProviderIconTile({ provider, baseUrl }: { provider: LlmProvider; baseUrl?: string | null }) {
	return (
		<div className='flex size-9 shrink-0 items-center justify-center rounded-lg border border-border bg-muted/40'>
			<LlmProviderIcon provider={provider} baseUrl={baseUrl} className='size-4 opacity-80' />
		</div>
	);
}

function ProviderDetails({
	provider,
	apiKeyPreview,
	credentialPreviews,
	baseUrl,
	status,
	linkStatusToWallet,
}: {
	provider: LlmProvider;
	apiKeyPreview?: string | null;
	credentialPreviews?: Record<string, string> | null;
	baseUrl?: string | null;
	status?: string;
	linkStatusToWallet: boolean;
}) {
	const credentials = [
		...(apiKeyPreview ? [apiKeyPreview] : []),
		...Object.entries(credentialPreviews ?? {}).map(([key, preview]) => `${key}: ${preview}`),
	];

	return (
		<div className='flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-muted-foreground'>
			{credentials.length > 0 ? (
				credentials.map((credential) => (
					<span key={credential} className='font-mono'>
						{credential}
					</span>
				))
			) : (
				<ProviderStatus provider={provider} status={status} linkStatusToWallet={linkStatusToWallet} />
			)}
			{baseUrl && (
				<>
					<span className='text-border'>•</span>
					<span className='max-w-[240px] truncate' title={baseUrl}>
						{baseUrl}
					</span>
				</>
			)}
		</div>
	);
}

function ProviderStatus({
	provider,
	status,
	linkStatusToWallet,
}: {
	provider: LlmProvider;
	status?: string;
	linkStatusToWallet: boolean;
}) {
	if (status && linkStatusToWallet) {
		return (
			<Link
				to='/settings/organization/billing'
				search={{ checkout: undefined, portal: undefined, creditCheckout: undefined }}
				className='hover:text-foreground hover:underline'
			>
				{status}
			</Link>
		);
	}
	return <span>{status ?? describeEnvironmentCredentials(provider)}</span>;
}

function ProviderModels({
	provider,
	configId,
	enabledModels,
	getModelDisplayName,
}: {
	provider: LlmProvider;
	configId?: string;
	enabledModels?: string[] | null;
	getModelDisplayName: ProviderCardProps['getModelDisplayName'];
}) {
	const defaultModelId = getDefaultModelId(provider);

	if (enabledModels && enabledModels.length > 0) {
		return (
			<div className='flex flex-wrap gap-1.5'>
				{enabledModels.map((modelId) => (
					<ModelChip key={modelId} title={modelId}>
						{getModelDisplayName(provider, modelId, configId)}
					</ModelChip>
				))}
			</div>
		);
	}

	if (defaultModelId) {
		return (
			<div className='flex flex-wrap gap-1.5'>
				<ModelChip title={defaultModelId}>
					{getModelDisplayName(provider, defaultModelId, configId)}
					<span className='text-muted-foreground'>default</span>
				</ModelChip>
			</div>
		);
	}

	return (
		<p className='flex items-center gap-1.5 text-xs text-amber-600 dark:text-amber-500'>
			<TriangleAlert className='size-3.5 shrink-0' />
			No model yet — add one to use this provider
		</p>
	);
}

function ModelChip({ title, children }: { title: string; children: ReactNode }) {
	return (
		<span
			title={title}
			className='inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/40 px-2 py-0.5 text-xs text-foreground'
		>
			{children}
		</span>
	);
}

function describeEnvironmentCredentials(provider: LlmProvider): string {
	const apiKey = getProviderAuth(provider).apiKey;
	if (apiKey === 'required') {
		return 'API key from environment';
	}
	return apiKey === 'optional' ? 'Using credentials from environment' : 'No API key required';
}
