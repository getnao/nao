import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, Copy, KeyRound, Trash2 } from 'lucide-react';

import { useCopyToClipboard } from '@/hooks/use-copy-to-clipboard';
import { trpc } from '@/main';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { SettingsCard } from '@/components/ui/settings-card';

interface OrgApiKeysProps {
	isAdmin?: boolean;
	deployUrl?: string;
	title?: string;
	description?: string;
}

export function OrgApiKeys({
	isAdmin = false,
	deployUrl,
	title = 'Organization API keys',
	description = 'Generate organization-scoped API keys for actions like deploying a project from the nao CLI.',
}: OrgApiKeysProps) {
	const queryClient = useQueryClient();
	const organizationId = useQuery(trpc.organization.get.queryOptions()).data?.id ?? null;
	const [createdKey, setCreatedKey] = useState<{ organizationId: string | null; plaintext: string } | null>(null);
	const latestPlaintextKey = createdKey?.organizationId === organizationId ? createdKey.plaintext : null;

	const apiKeys = useQuery({
		...trpc.apiKey.list.queryOptions(),
		enabled: isAdmin,
	});

	const revokeApiKey = useMutation(
		trpc.apiKey.revoke.mutationOptions({
			onSuccess: async () => {
				await queryClient.invalidateQueries({ queryKey: trpc.apiKey.list.queryOptions().queryKey });
			},
		}),
	);

	if (!isAdmin) {
		return null;
	}

	return (
		<SettingsCard title={title} description={description}>
			<DeployKeyGenerator
				deployUrl={deployUrl}
				latestPlaintextKey={latestPlaintextKey}
				onPlaintextKeyCreated={(plaintext) => {
					setCreatedKey({ organizationId, plaintext });
				}}
			/>

			<div className='space-y-3'>
				<div className='text-sm font-medium text-foreground'><LocalizedText text={"Existing keys"} /></div>
				{apiKeys.isLoading ? (
					<div className='text-sm text-muted-foreground'><LocalizedText text={"Loading API keys..."} /></div>
				) : apiKeys.data?.length ? (
					<div className='space-y-2'>
						{apiKeys.data.map((apiKey) => (
							<div
								key={apiKey.id}
								className='flex flex-col gap-3 rounded-lg border border-border/60 bg-background p-3 sm:flex-row sm:items-center sm:justify-between'
							>
								<div className='min-w-0 space-y-1'>
									<div className='text-sm font-medium text-foreground'>
										{apiKey.name}{' '}
										<span className='text-xs font-mono text-muted-foreground'>
											{apiKey.keyPrefix}...
										</span>
									</div>
									<div className='text-xs text-muted-foreground'><LocalizedText text={"Created "} />{formatDate(apiKey.createdAt)}
										{apiKey.lastUsedAt
											? ` • Last used ${formatDate(apiKey.lastUsedAt)}`
											: <LocalizedText text={" • Never used"} />}
									</div>
								</div>
								<Button
									variant='outline'
									size='sm'
									onClick={() => revokeApiKey.mutate({ id: apiKey.id })}
									disabled={revokeApiKey.isPending}
								>
									<Trash2 className='size-3.5' /><LocalizedText text={"Revoke"} /></Button>
							</div>
						))}
					</div>
				) : (
					<div className='text-sm text-muted-foreground'><LocalizedText text={"No API keys created yet."} /></div>
				)}
			</div>
		</SettingsCard>
	);
}

interface DeployKeyGeneratorProps {
	deployUrl?: string;
	latestPlaintextKey: string | null;
	onPlaintextKeyCreated: (plaintextKey: string) => void;
}

export function DeployKeyGenerator({ deployUrl, latestPlaintextKey, onPlaintextKeyCreated }: DeployKeyGeneratorProps) {
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const [name, setName] = useState('Deploy key');
	const { isCopied: isKeyCopied, copy: copyKey } = useCopyToClipboard();
	const { isCopied: isCommandCopied, copy: copyCommand } = useCopyToClipboard();
	const createApiKey = useMutation(
		trpc.apiKey.create.mutationOptions({
			onSuccess: async (result) => {
				onPlaintextKeyCreated(result.plaintext);
				setName('Deploy key');
				await queryClient.invalidateQueries({ queryKey: trpc.apiKey.list.queryOptions().queryKey });
			},
		}),
	);
	const deployCommand = useMemo(() => {
		if (!deployUrl || !latestPlaintextKey) {
			return null;
		}

		return `nao deploy ${deployUrl} --api-key ${latestPlaintextKey}`;
	}, [deployUrl, latestPlaintextKey]);

	const handleCreate = async () => {
		const trimmedName = name.trim();
		if (!trimmedName) {
			return;
		}

		await createApiKey.mutateAsync({ name: trimmedName });
	};

	return (
		<div className='flex flex-col gap-4'>
			<div className='flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/30 p-4'>
				<div className='flex items-start gap-3'>
					<div className='flex size-9 items-center justify-center rounded-md bg-background text-muted-foreground'>
						<KeyRound className='size-4' />
					</div>
					<div className='min-w-0 flex-1 space-y-1'>
						<div className='text-sm font-medium text-foreground'><LocalizedText text={"Generate a deploy key"} /></div>
						<p className='text-sm text-muted-foreground'><LocalizedText text={"Create an API key for your organization, then use it with"} />{' '}
							<code className='dollar'><LocalizedText text={"nao deploy"} /></code><LocalizedText text={" to upload a project context."} /></p>
					</div>
				</div>

				<div className='flex flex-col gap-2 sm:flex-row'>
					<Input
						value={name}
						onChange={(event) => setName(event.target.value)}
						placeholder={t("Deploy key")}
						aria-label={t("API key name")}
					/>
					<Button
						variant='primary-gradient'
						onClick={() => handleCreate().catch(console.error)}
						disabled={!name.trim()}
						isLoading={createApiKey.isPending}
					><LocalizedText text={"Generate API key"} /></Button>
				</div>
			</div>

			{latestPlaintextKey && (
				<div className='flex flex-col gap-3 rounded-lg border border-amber-200 bg-amber-50/60 p-4 dark:border-amber-900 dark:bg-amber-950/20'>
					<div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
						<div className='space-y-1'>
							<div className='text-sm font-medium text-foreground'><LocalizedText text={"New API key"} /></div>
							<p className='text-sm text-muted-foreground'><LocalizedText text={"Copy it now. This is the only time the full key will be shown."} /></p>
						</div>
						<Button
							variant='outline'
							size='sm'
							onClick={() => copyKey(latestPlaintextKey).catch(console.error)}
						>
							{isKeyCopied ? (
								<Check className='size-3.5 text-green-500' />
							) : (
								<Copy className='size-3.5' />
							)}
							{isKeyCopied ? <LocalizedText text={"Copied"} /> : <LocalizedText text={"Copy key"} />}
						</Button>
					</div>

					<code className='overflow-x-auto rounded-md border bg-background px-3 py-2 text-xs font-mono break-all'>
						{latestPlaintextKey}
					</code>
				</div>
			)}

			{deployCommand && (
				<div className='flex flex-col gap-3 rounded-lg border border-border/60 bg-muted/30 p-4'>
					<div className='flex flex-col gap-2 sm:flex-row sm:items-start sm:justify-between'>
						<div className='space-y-1'>
							<div className='text-sm font-medium text-foreground'><LocalizedText text={"Deploy command"} /></div>
							<p className='text-sm text-muted-foreground'><LocalizedText text={"Run this from the folder that contains "} /><code><LocalizedText text={"nao_config.yaml"} /></code>.
							</p>
						</div>
						<Button
							variant='outline'
							size='sm'
							onClick={() => copyCommand(deployCommand).catch(console.error)}
						>
							{isCommandCopied ? (
								<Check className='size-3.5 text-green-500' />
							) : (
								<Copy className='size-3.5' />
							)}
							{isCommandCopied ? <LocalizedText text={"Copied"} /> : <LocalizedText text={"Copy command"} />}
						</Button>
					</div>

					<code className='overflow-x-auto rounded-md border bg-background px-3 py-2 text-xs font-mono whitespace-pre'>
						{deployCommand}
					</code>
				</div>
			)}
		</div>
	);
}

function formatDate(timestamp: number | null) {
	if (!timestamp) {
		return 'never';
	}

	return new Date(timestamp).toLocaleString();
}
