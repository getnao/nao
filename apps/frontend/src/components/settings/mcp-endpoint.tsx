import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Check, ChevronLeft, ChevronRight, Copy, Plus, RotateCw, Trash2 } from 'lucide-react';
import { Fragment, useEffect, useState } from 'react';
import type { LlmSelectedModel } from '@nao/shared/types';
import type { SegmentedControlOption } from '@/components/ui/segmented-control';
import { McpToolsCard } from '@/components/settings/mcp-tools';
import { findModel, ModelSelectField } from '@/components/settings/model-select-field';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { SegmentedControl } from '@/components/ui/segmented-control';
import { SettingsCard } from '@/components/ui/settings-card';
import { SettingsToggleRow } from '@/components/ui/settings-toggle-row';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { authClient } from '@/lib/auth-client';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

export type McpEndpointSection = 'setup' | 'tools' | 'connect' | 'activity';

const SECTIONS: SegmentedControlOption<McpEndpointSection>[] = [
	{ value: 'setup', label: 'Setup' },
	{ value: 'tools', label: 'Tools' },
	{ value: 'connect', label: 'Connect' },
	{ value: 'activity', label: 'Activity' },
];

interface Props {
	isAdmin: boolean;
	section: McpEndpointSection;
	onSectionChange: (section: McpEndpointSection) => void;
}

export function isMcpEndpointSection(value: unknown): value is McpEndpointSection {
	return SECTIONS.some((section) => section.value === value);
}

export function McpEndpointSettings({ isAdmin, section, onSectionChange }: Props) {
	const { t } = useLocale();
	const settingsQuery = useQuery(trpc.mcpEndpoint.getSettings.queryOptions());
	const settings = settingsQuery.data;
	const modes = {
		endpointEnabled: settings?.enabled ?? true,
		subAgentModeEnabled: settings?.subAgentModeEnabled ?? true,
		contextLayerModeEnabled: settings?.contextLayerModeEnabled ?? true,
	};
	const sections = isAdmin ? SECTIONS : SECTIONS.filter((option) => option.value !== 'activity');
	const activeSection = sections.some((option) => option.value === section) ? section : 'setup';

	return (
		<div className='flex flex-col gap-8'>
			<SegmentedControl
				label={t("nao MCP sections")}
				options={sections}
				value={activeSection}
				onChange={onSectionChange}
				className='self-start'
			/>
			<div className='flex flex-col gap-12'>
				{activeSection === 'setup' && (
					<EndpointCard isAdmin={isAdmin} modes={modes} subAgentModel={settings?.subAgentModel ?? null} />
				)}
				{activeSection === 'tools' && <McpToolsCard {...modes} />}
				{activeSection === 'connect' && (
					<>
						<ConnectionCard />
						{isAdmin && <OAuthClientsCard />}
					</>
				)}
				{activeSection === 'activity' && <CallLogsCard />}
			</div>
		</div>
	);
}

function EndpointCard({
	isAdmin,
	modes,
	subAgentModel,
}: {
	isAdmin: boolean;
	modes: { endpointEnabled: boolean; subAgentModeEnabled: boolean; contextLayerModeEnabled: boolean };
	subAgentModel: LlmSelectedModel | null;
}) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const updateMutation = useMutation(
		trpc.mcpEndpoint.updateSettings.mutationOptions({
			onMutate: async (newSettings) => {
				const queryKey = trpc.mcpEndpoint.getSettings.queryOptions().queryKey;
				await queryClient.cancelQueries({ queryKey });
				const prev = queryClient.getQueryData(queryKey);
				if (prev) {
					queryClient.setQueryData(queryKey, { ...prev, ...newSettings });
				}
				return { prev };
			},
			onError: (_err, _vars, context) => {
				if (context?.prev) {
					queryClient.setQueryData(trpc.mcpEndpoint.getSettings.queryOptions().queryKey, context.prev);
				}
			},
			onSettled: () => {
				queryClient.invalidateQueries({ queryKey: trpc.mcpEndpoint.getSettings.queryOptions().queryKey });
				queryClient.invalidateQueries({ queryKey: trpc.project.getDefaultModels.queryOptions().queryKey });
			},
		}),
	);

	const pending = updateMutation.isPending;
	const modeDisabled = !isAdmin || !modes.endpointEnabled || pending;

	const toggle = (field: string, value: boolean) => {
		updateMutation.mutate({ [field]: value });
	};

	return (
		<SettingsCard
			title={t("MCP Server")}
			description={t("Allow external AI clients (Claude, Cursor, Codex, ChatGPT, etc.) to connect, and choose what they can do.")}
			divide
			className='gap-4 *:not-last:pb-4'
		>
			<SettingsToggleRow
				id='mcp-enabled'
				label={t("Enable MCP endpoint")}
				description=''
				checked={modes.endpointEnabled}
				onCheckedChange={(v) => toggle('enabled', v)}
				disabled={!isAdmin || pending}
			/>
			<div className='flex flex-col gap-4'>
				<SettingsToggleRow
					id='mcp-sub-agent-mode'
					label={t("Sub-agent mode")}
					description={renderInline(
						translateSettingsText("Delegates analytics tasks to nao's agent through `ask_nao`, on the model selected below (or the project default chat model) unless the caller names a `model`. The full reasoning trace is saved as a chat visible in the nao UI."),
					)}
					checked={modes.subAgentModeEnabled}
					onCheckedChange={(v) => toggle('subAgentModeEnabled', v)}
					disabled={modeDisabled}
				/>
				{modes.subAgentModeEnabled && (
					<SubAgentModelField
						value={subAgentModel}
						disabled={modeDisabled}
						onChange={(selection) => updateMutation.mutate({ subAgentModel: selection })}
					/>
				)}
			</div>
			<SettingsToggleRow
				id='mcp-context-layer-mode'
				label={t("Context-layer mode")}
				description={t("Gives the client direct access to the project context and the databases: it drives the analysis step by step.")}
				checked={modes.contextLayerModeEnabled}
				onCheckedChange={(v) => toggle('contextLayerModeEnabled', v)}
				disabled={modeDisabled}
			/>
		</SettingsCard>
	);
}

function SubAgentModelField({
	value,
	disabled,
	onChange,
}: {
	value: LlmSelectedModel | null;
	disabled: boolean;
	onChange: (selection: LlmSelectedModel | null) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const availableModels = useQuery(trpc.project.listAvailableTranscribeModels.queryOptions());
	const defaultChatModel = useQuery(trpc.project.getDefaultChatModel.queryOptions());
	const models = availableModels.data ?? [];
	const chatDefault = defaultChatModel.data
		? {
				...defaultChatModel.data,
				name: findModel(models, defaultChatModel.data)?.name ?? defaultChatModel.data.modelId,
			}
		: null;

	if (models.length === 0) {
		return null;
	}

	return (
		<ModelSelectField
			label={t("Sub-agent model")}
			description={renderInline(
				translateSettingsText("The model `ask_nao` answers with. Leave it on the default chat model to follow the project-wide choice from Agent › Models."),
			)}
			value={value}
			unavailableWarning='The selected model is no longer offered to users. ask_nao falls back to another available model until you pick a new one.'
			defaultOption={{ label: 'Default chat model', model: chatDefault }}
			availableModels={models}
			disabled={disabled}
			onChange={onChange}
		/>
	);
}

type Method = {
	label?: string;
	steps: string[];
	config?: string;
	configLabel?: string;
};

type Provider = {
	id: string;
	label: string;
	methods: Method[];
};

const TOKEN_PLACEHOLDER = '<token>';

function ConnectionCard() {
	const projectQuery = useQuery(trpc.project.getCurrent.queryOptions());
	const project = projectQuery.data;

	if (!project) {
		return null;
	}

	return <ConnectionGuide projectName={project.name} endpointUrl={`${window.location.origin}/mcp/${project.id}`} />;
}

function ConnectionGuide({ projectName, endpointUrl }: { projectName: string; endpointUrl: string }) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	const cursorConfig = JSON.stringify({ mcpServers: { nao: { type: 'http', url: endpointUrl } } }, null, 2);

	const claudeDesktopConfig = JSON.stringify(
		{ mcpServers: { nao: { command: 'npx', args: ['-y', 'mcp-remote', endpointUrl] } } },
		null,
		2,
	);

	const vscodeConfig = JSON.stringify({ servers: { nao: { type: 'http', url: endpointUrl } }, inputs: [] }, null, 2);

	const manualTokenConfig = JSON.stringify(
		{
			mcpServers: {
				nao: {
					type: 'http',
					url: endpointUrl,
					headers: { Authorization: `Bearer ${TOKEN_PLACEHOLDER}` },
				},
			},
		},
		null,
		2,
	);

	const providers: Provider[] = [
		{
			id: 'cursor',
			label: 'Cursor',
			methods: [
				{
					steps: [
						'Open {Settings > Tools & MCP}.',
						'Click `New MCP Server` and paste the JSON below — or edit `.cursor/mcp.json` manually.',
						'Authenticate in your browser when prompted.',
					],
					config: cursorConfig,
					configLabel: 'JSON config',
				},
			],
		},
		{
			id: 'codex',
			label: 'Codex',
			methods: [
				{
					steps: [
						'Open {Settings > MCP servers > + Add server > Streamable HTTP}.',
						'Paste the URL below into the URL field, then save.',
						'Authenticate in your browser when prompted.',
					],
					config: endpointUrl,
					configLabel: 'MCP Endpoint URL',
				},
			],
		},
		{
			id: 'chatgpt',
			label: 'ChatGPT',
			methods: [
				{
					steps: [
						'Open {Settings > Apps > Advanced settings}.',
						'Activate `Developer mode` if not already enabled.',
						'Click `Create app` and paste the URL below into the `MCP Server URL` field.',
						'Keep authentication as `OAuth` and click `Create`.',
						'Authenticate in your browser when prompted.',
					],
					config: endpointUrl,
					configLabel: 'MCP Endpoint URL',
				},
			],
		},
		{
			id: 'copilot',
			label: 'Copilot (VS Code)',
			methods: [
				{
					label: 'Via Settings UI',
					steps: [
						'Open {Settings > MCP Servers > +}.',
						'Paste the URL below into the `MCP Endpoint URL` field, then save.',
						'Authenticate in your browser when prompted.',
					],
					config: endpointUrl,
					configLabel: 'MCP Endpoint URL',
				},
				{
					label: 'Via config file',
					steps: [
						'Open `<your_project>/.vscode/mcp.json` (create it if missing).',
						'Paste the JSON below.',
						'Authenticate in your browser when prompted.',
					],
					config: vscodeConfig,
					configLabel: 'JSON config',
				},
			],
		},
		{
			id: 'claude-code',
			label: 'Claude Code',
			methods: [
				{
					steps: ['Open `<your_project>/.claude/settings.local.json`.', 'Paste the config below.'],
					config: manualTokenConfig,
					configLabel: 'JSON config',
				},
			],
		},
		{
			id: 'claude-desktop',
			label: 'Claude Desktop',
			methods: [
				{
					label: 'Via Settings UI',
					steps: [
						'Open {Settings > Connectors > Add custom connector}.',
						'Set `Name` to anything, and `Remote MCP Server URL` to the URL below.',
						'Enable the connector and authenticate in your browser.',
					],
					config: endpointUrl,
					configLabel: 'MCP Endpoint URL',
				},
				{
					label: 'Via config file',
					steps: [
						'Open `claude_desktop_config.json`, generally located in `~/Library/Application Support/Claude/`.',
						'Add the server using the JSON below.',
						'Restart Claude Desktop and authenticate when prompted.',
					],
					config: claudeDesktopConfig,
					configLabel: 'JSON config',
				},
			],
		},
		{
			id: 'dust',
			label: 'Dust',
			methods: [
				{
					steps: [
						'Open {Spaces > Tools} and click `Add Tool > Add MCP Server`.',
						'Paste the URL below into the `MCP server URL` field — keep the `?chart_output=data` parameter: it returns chart config and data so Dust agents can render charts as interactive frames.',
						'Authenticate in your browser when prompted.',
					],
					config: `${endpointUrl}?chart_output=data`,
					configLabel: 'MCP Endpoint URL',
				},
			],
		},
		{
			id: 'cli',
			label: 'CLI',
			methods: [
				{
					steps: ['Use the config below in your MCP client.'],
					config: manualTokenConfig,
					configLabel: 'JSON config',
				},
			],
		},
	];

	const [active, setActive] = useState(0);
	const selected = providers[active];

	const needsToken = selected.methods.some((m) => m.config?.includes(TOKEN_PLACEHOLDER));
	const tokenQuery = useQuery({
		...trpc.mcpEndpoint.getBearerToken.queryOptions(),
		enabled: needsToken,
		staleTime: 0,
	});

	const goPrev = () => setActive((i) => (i === 0 ? providers.length - 1 : i - 1));
	const goNext = () => setActive((i) => (i === providers.length - 1 ? 0 : i + 1));

	return (
		<SettingsCard
			title={t("Connection guide")}
			description={formatLocaleText(translateSettingsTemplate, "The endpoint URL is scoped to {0}. Switch project to get the URL of another one.", [projectName])}
		>
			<div className='flex flex-col gap-4'>
				<div className='flex gap-2 flex-wrap items-center'>
					{providers.map((p, i) => (
						<Button
							key={p.id}
							size='sm'
							variant={i === active ? 'primary-gradient' : 'outline'}
							onClick={() => setActive(i)}
						>
							{p.label}
						</Button>
					))}
					<div className='flex items-center gap-1.5 ml-auto'>
						<Button variant='outline' size='icon-sm' onClick={goPrev} aria-label={t("Previous provider")}>
							<ChevronLeft className='size-3.5' />
						</Button>
						<Button variant='outline' size='icon-sm' onClick={goNext} aria-label={t("Next provider")}>
							<ChevronRight className='size-3.5' />
						</Button>
					</div>
				</div>

				<div className='rounded-lg p-3 flex flex-col divide-y divide-border'>
					{selected.methods.map((method, i) => (
						<div
							key={i}
							className={`flex flex-col gap-3 ${i > 0 ? 'pt-3' : ''} ${i < selected.methods.length - 1 ? 'pb-3' : ''}`}
						>
							{method.label && (
								<p className='text-xs font-medium text-foreground'><LocalizedText text={"Method "} />{i + 1} — {method.label}
								</p>
							)}
							<StepsList steps={method.steps} />
							{method.config && (
								<ConfigBlock
									label={method.configLabel ?? t("Config")}
									template={method.config}
									token={tokenQuery.data?.token}
								/>
							)}
						</div>
					))}
				</div>
			</div>
		</SettingsCard>
	);
}

function StepsList({ steps }: { steps: string[] }) {
	return (
		<ol className='text-xs text-muted-foreground list-decimal pl-4 space-y-1'>
			{steps.map((step, i) => (
				<li key={i}>{renderInline(step)}</li>
			))}
		</ol>
	);
}

function ConfigBlock({ label, template, token }: { label: string; template: string; token?: string }) {
	const segments = token ? template.split(TOKEN_PLACEHOLDER) : [template];
	const text = segments.join(token ?? '');

	return (
		<div className='rounded-md border border-border overflow-hidden'>
			<div className='flex items-center justify-between bg-muted/60 px-2 py-1 border-b border-border'>
				<span className='text-[0.7rem] text-muted-foreground'>{label}</span>
				<CopyButton text={text} />
			</div>
			<pre className='text-xs bg-muted p-2 overflow-x-auto'>
				<code>
					{segments.map((segment, i) => (
						<Fragment key={i}>
							{i > 0 && token && <RotatableToken token={token} />}
							{segment}
						</Fragment>
					))}
				</code>
			</pre>
		</div>
	);
}

function RotatableToken({ token }: { token: string }) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const [confirmOpen, setConfirmOpen] = useState(false);
	const rotateMutation = useRotateBearerToken(() => setConfirmOpen(false));

	return (
		<span className='group/token relative'>
			{token}
			<button
				type='button'
				onClick={() => setConfirmOpen(true)}
				aria-label={t("Rotate token")}
				title={t("Rotate token")}
				className='absolute -right-7 top-1/2 -translate-y-1/2 p-0.5 pl-1.5 rounded cursor-pointer text-muted-foreground opacity-0 transition-opacity hover:text-foreground focus-visible:opacity-100 group-hover/token:opacity-100'
			>
				<RotateCw className='size-3' />
			</button>
			<ConfirmationDialog
				open={confirmOpen}
				preventCloseWhilePending
				onOpenChange={(open) => {
					setConfirmOpen(open);
					rotateMutation.reset();
				}}
				title={t("Rotate bearer token?")}
				description={t("A new token will be generated. MCP clients using the current token will stop working until you update their config.")}
				confirmLabel={translateSettingsText("Rotate")}
				onConfirm={() => rotateMutation.mutate()}
				isPending={rotateMutation.isPending}
				error={rotateMutation.error?.message}
			/>
		</span>
	);
}

function useRotateBearerToken(onRotated: () => void) {
	const queryClient = useQueryClient();
	return useMutation({
		mutationFn: async () => {
			const { data, error } = await authClient.$fetch<{ token: string }>('/rotate-session', {
				method: 'POST',
				body: {},
			});
			if (error) {
				throw new Error(error.message ?? 'Failed to rotate the token.');
			}
			return data;
		},
		onSuccess: async (data) => {
			const queryKey = trpc.mcpEndpoint.getBearerToken.queryOptions().queryKey;
			await queryClient.cancelQueries({ queryKey });
			queryClient.setQueryData(queryKey, data);
			authClient.$store.notify('$sessionSignal');
			onRotated();
		},
	});
}

/**
 * Renders a string with two inline syntaxes:
 *  - `code` → small code badge (bg, monospace) — for file paths, JSON keys, identifiers
 *  - {Foo > Bar > Baz} → breadcrumb (no bg, monospace, › separators) — for menu paths
 */
function renderInline(text: string) {
	const parts = text.split(/(\{[^}]+\}|`[^`]+`)/g);
	return parts.map((part, i) => {
		if (part.startsWith('`') && part.endsWith('`')) {
			return (
				<code key={i} className='text-[0.7rem] text-foreground bg-muted px-1 py-0.5 rounded'>
					{part.slice(1, -1)}
				</code>
			);
		}
		if (part.startsWith('{') && part.endsWith('}')) {
			const segments = part.slice(1, -1).split(/\s*>\s*/);
			return (
				<span key={i} className='font-mono text-foreground'>
					{segments.map((seg, j) => (
						<span key={j}>
							{j > 0 && <span className='text-muted-foreground/60 mx-1'>›</span>}
							{seg}
						</span>
					))}
				</span>
			);
		}
		return <span key={i}>{part}</span>;
	});
}

function CopyButton({ text }: { text: string }) {
	const [copied, setCopied] = useState(false);

	const handleCopy = async () => {
		await navigator.clipboard.writeText(text);
		setCopied(true);
		setTimeout(() => setCopied(false), 2000);
	};

	return (
		<Button variant='outline' size='sm' onClick={handleCopy} className='shrink-0'>
			{copied ? <Check className='size-3.5 mr-1.5' /> : <Copy className='size-3.5 mr-1.5' />}
			{copied ? <LocalizedText text={"Copied"} /> : <LocalizedText text={"Copy"} />}
		</Button>
	);
}

type CreatedClient = { clientId: string; clientSecret: string | null };

function OAuthClientsCard() {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const queryClient = useQueryClient();
	// OAuth clients are deployment-wide (no per-workspace scoping), so this is self-hosted only —
	// the backend enforces the same restriction. Wait for the config to resolve before deciding, so
	// on cloud we neither fire the list request nor flash the card (naoMode is unknown until then).
	const configQuery = useQuery(trpc.system.getPublicConfig.queryOptions());
	const isCloud = configQuery.data?.naoMode === 'cloud';
	const clientsQuery = useQuery({
		...trpc.mcpOAuthClients.list.queryOptions(),
		enabled: configQuery.isSuccess && !isCloud,
	});
	const listKey = trpc.mcpOAuthClients.list.queryOptions().queryKey;

	const [addOpen, setAddOpen] = useState(false);
	const [created, setCreated] = useState<CreatedClient | null>(null);
	const [deleteClientId, setDeleteClientId] = useState<string | null>(null);

	const invalidate = () => queryClient.invalidateQueries({ queryKey: listKey });

	const createMutation = useMutation(
		trpc.mcpOAuthClients.create.mutationOptions({
			onSuccess: (result) => {
				setAddOpen(false);
				setCreated(result);
				invalidate();
			},
		}),
	);

	const deleteMutation = useMutation(
		trpc.mcpOAuthClients.delete.mutationOptions({
			onSuccess: () => {
				setDeleteClientId(null);
				invalidate();
			},
		}),
	);

	const clients = clientsQuery.data ?? [];

	// Render nothing until the mode is known, and never on cloud.
	if (!configQuery.isSuccess || isCloud) {
		return null;
	}

	return (
		<SettingsCard
			title={t("Connected apps")}
			description={t("OAuth clients external MCP tools use to connect to this workspace (Claude, Cursor, dust.tt, …).")}
		>
			<div className='flex justify-end'>
				<Button size='sm' variant='outline' onClick={() => setAddOpen(true)}>
					<Plus className='size-3.5 mr-1.5' /><LocalizedText text={"Add client"} /></Button>
			</div>

			{clientsQuery.isLoading ? (
				<p className='text-sm text-muted-foreground text-center py-4'><LocalizedText text={"Loading…"} /></p>
			) : clientsQuery.isError ? (
				<p className='text-sm text-destructive text-center py-4'><LocalizedText text={"Failed to load OAuth clients."} /></p>
			) : clients.length === 0 ? (
				<p className='text-sm text-muted-foreground text-center py-4'><LocalizedText text={"No OAuth clients yet."} /></p>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead><LocalizedText text={"Name"} /></TableHead>
							<TableHead><LocalizedText text={"Client ID"} /></TableHead>
							<TableHead><LocalizedText text={"Type"} /></TableHead>
							<TableHead className='w-8' />
						</TableRow>
					</TableHeader>
					<TableBody>
						{clients.map((client) => (
							<TableRow key={client.clientId}>
								<TableCell className='text-sm'>{client.name ?? '—'}</TableCell>
								<TableCell>
									<code className='text-xs'>{client.clientId}</code>
								</TableCell>
								<TableCell>
									<Badge variant='outline'>{client.isPublic ? <LocalizedText text={"Public"} /> : <LocalizedText text={"Confidential"} />}</Badge>
								</TableCell>
								<TableCell>
									<Button
										variant='ghost'
										size='icon-sm'
										aria-label={t("Delete client")}
										onClick={() => setDeleteClientId(client.clientId)}
									>
										<Trash2 className='size-3.5' />
									</Button>
								</TableCell>
							</TableRow>
						))}
					</TableBody>
				</Table>
			)}

			<AddClientDialog
				open={addOpen}
				onOpenChange={(open) => {
					// Don't let a close race an in-flight create — the one-time secret would be lost.
					if (!open && createMutation.isPending) {
						return;
					}
					setAddOpen(open);
					if (!open) {
						createMutation.reset();
					}
				}}
				onCreate={(input) => createMutation.mutate(input)}
				pending={createMutation.isPending}
				error={createMutation.error?.message ?? null}
			/>

			<CreatedClientDialog created={created} onOpenChange={(open) => !open && setCreated(null)} />

			<ConfirmationDialog
				open={deleteClientId !== null}
				preventCloseWhilePending
				onOpenChange={(open) => {
					// preventCloseWhilePending blocks closing mid-delete; still guard the reset.
					if (!open && !deleteMutation.isPending) {
						setDeleteClientId(null);
						deleteMutation.reset();
					}
				}}
				title={t("Delete OAuth client?")}
				description={t("Apps using this client will immediately lose access to the MCP endpoint. This cannot be undone.")}
				confirmLabel={translateSettingsText("Delete")}
				isPending={deleteMutation.isPending}
				error={deleteMutation.error?.message}
				onConfirm={() => {
					if (deleteClientId) {
						deleteMutation.mutate({ clientId: deleteClientId });
					}
				}}
			/>
		</SettingsCard>
	);
}

function AddClientDialog({
	open,
	onOpenChange,
	onCreate,
	pending,
	error,
}: {
	open: boolean;
	onOpenChange: (open: boolean) => void;
	onCreate: (input: { name: string; redirectUris: string[]; confidential: boolean }) => void;
	pending: boolean;
	error: string | null;
}) {
	const { t } = useLocale();
	const [name, setName] = useState('');
	const [redirectUri, setRedirectUri] = useState('');
	const [confidential, setConfidential] = useState(true);

	// Reset once the dialog is closed (the parent closes it only on success), so a fresh open never
	// shows the previous client's values. Inputs are kept while it stays open — e.g. after an error.
	useEffect(() => {
		if (!open) {
			setName('');
			setRedirectUri('');
			setConfidential(true);
		}
	}, [open]);

	const canSubmit = name.trim().length > 0 && redirectUri.trim().length > 0 && !pending;

	const submit = () => {
		if (!canSubmit) {
			return;
		}
		onCreate({ name: name.trim(), redirectUris: [redirectUri.trim()], confidential });
	};

	return (
		<Dialog open={open} onOpenChange={onOpenChange}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle><LocalizedText text={"Add OAuth client"} /></DialogTitle>
					<DialogDescription><LocalizedText text={"Register a client for an external MCP tool. The secret is shown once after creation."} /></DialogDescription>
				</DialogHeader>

				<div className='grid gap-4'>
					<div className='grid gap-2'>
						<label htmlFor='oauth-client-name' className='text-sm font-medium text-foreground'><LocalizedText text={"Name"} /></label>
						<Input
							id='oauth-client-name'
							placeholder={t("dust.tt")}
							value={name}
							onChange={(e) => setName(e.target.value)}
						/>
					</div>
					<div className='grid gap-2'>
						<label htmlFor='oauth-client-redirect' className='text-sm font-medium text-foreground'><LocalizedText text={"Redirect URI"} /></label>
						<Input
							id='oauth-client-redirect'
							placeholder={t("https://eu.dust.tt/oauth/mcp_static/finalize")}
							value={redirectUri}
							onChange={(e) => setRedirectUri(e.target.value)}
						/>
					</div>
					<div className='flex items-center justify-between'>
						<div>
							<label htmlFor='oauth-client-confidential' className='text-sm font-medium text-foreground'><LocalizedText text={"Confidential client"} /></label>
							<p className='text-xs text-muted-foreground'><LocalizedText text={"Issues a client secret (server-to-server). Turn off for PKCE-only public clients."} /></p>
						</div>
						<Switch
							id='oauth-client-confidential'
							checked={confidential}
							onCheckedChange={setConfidential}
						/>
					</div>

					{error && <p className='text-sm text-destructive'>{error}</p>}
				</div>

				<div className='flex justify-end gap-2'>
					<Button variant='outline' onClick={() => onOpenChange(false)}><LocalizedText text={"Cancel"} /></Button>
					<Button onClick={submit} disabled={!canSubmit}><LocalizedText text={"Create"} /></Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

function CreatedClientDialog({
	created,
	onOpenChange,
}: {
	created: CreatedClient | null;
	onOpenChange: (open: boolean) => void;
}) {
	return (
		<Dialog open={created !== null} onOpenChange={onOpenChange}>
			<DialogContent className='sm:max-w-md'>
				<DialogHeader>
					<DialogTitle><LocalizedText text={"Client created"} /></DialogTitle>
					<DialogDescription>
						{created?.clientSecret
							? <LocalizedText text={"Copy the secret now — it is not shown again."} />
							: <LocalizedText text={"Public client — no secret is issued (PKCE only)."} />}
					</DialogDescription>
				</DialogHeader>

				{created && (
					<div className='grid gap-3'>
						<div className='grid gap-1'>
							<span className='text-xs font-medium text-muted-foreground'><LocalizedText text={"Client ID"} /></span>
							<div className='flex items-center gap-2'>
								<code className='text-xs bg-muted p-2 rounded flex-1 break-all'>
									{created.clientId}
								</code>
								<CopyButton text={created.clientId} />
							</div>
						</div>
						{created.clientSecret && (
							<div className='grid gap-1'>
								<span className='text-xs font-medium text-muted-foreground'><LocalizedText text={"Client secret"} /></span>
								<div className='flex items-center gap-2'>
									<code className='text-xs bg-muted p-2 rounded flex-1 break-all'>
										{created.clientSecret}
									</code>
									<CopyButton text={created.clientSecret} />
								</div>
							</div>
						)}
					</div>
				)}

				<div className='flex justify-end'>
					<Button onClick={() => onOpenChange(false)}><LocalizedText text={"Done"} /></Button>
				</div>
			</DialogContent>
		</Dialog>
	);
}

type CallLog = {
	id: string;
	userId: string;
	userName: string | null;
	toolName: string;
	durationMs: number | null;
	success: boolean;
	toolInput: unknown;
	toolOutput: unknown;
	calledAt: Date;
};

function CallLogsCard() {
	const { t } = useLocale();
	const callLogsQuery = useQuery({ ...trpc.mcpEndpoint.getCallLogs.queryOptions(), refetchInterval: 30_000 });
	const logs: CallLog[] = callLogsQuery.data ?? [];
	const { isLoading, isError } = callLogsQuery;
	const [expandedId, setExpandedId] = useState<string | null>(null);

	const toggle = (id: string) => setExpandedId((current) => (current === id ? null : id));

	return (
		<SettingsCard title={t("Recent MCP calls")} description={t("Last 50 calls from external clients.")} flush>
			{isLoading ? (
				<p className='p-4 text-sm text-muted-foreground text-center'><LocalizedText text={"Loading…"} /></p>
			) : isError ? (
				<p className='p-4 text-sm text-destructive text-center'><LocalizedText text={"Failed to load MCP call logs."} /></p>
			) : logs.length === 0 ? (
				<p className='p-4 text-sm text-muted-foreground text-center'><LocalizedText text={"No MCP calls recorded yet."} /></p>
			) : (
				<Table>
					<TableHeader>
						<TableRow>
							<TableHead className='w-8' />
							<TableHead><LocalizedText text={"Time"} /></TableHead>
							<TableHead><LocalizedText text={"User"} /></TableHead>
							<TableHead><LocalizedText text={"Tool"} /></TableHead>
							<TableHead><LocalizedText text={"Status"} /></TableHead>
						</TableRow>
					</TableHeader>
					<TableBody>
						{logs.map((log) => {
							const isExpanded = expandedId === log.id;
							return (
								<Fragment key={log.id}>
									<TableRow className='cursor-pointer' onClick={() => toggle(log.id)}>
										<TableCell className='text-muted-foreground'>
											<ChevronRight
												className={cn(
													'size-3.5 transition-transform',
													isExpanded && 'rotate-90',
												)}
											/>
										</TableCell>
										<TableCell className='text-xs text-muted-foreground whitespace-nowrap'>
											{formatRelativeTime(log.calledAt)}
										</TableCell>
										<TableCell className='text-sm'>{log.userName ?? <LocalizedText text={"Unknown"} />}</TableCell>
										<TableCell>
											<code className='text-xs'>{log.toolName}</code>
										</TableCell>
										<TableCell>
											<Badge variant={log.success ? 'outline' : 'destructive'}>
												{log.success ? <LocalizedText text={"OK"} /> : <LocalizedText text={"Error"} />}
											</Badge>
										</TableCell>
									</TableRow>
									{isExpanded && (
										<TableRow className='bg-muted/30 hover:bg-muted/30'>
											<TableCell colSpan={5} className='whitespace-normal py-3'>
												<CallLogDetails log={log} />
											</TableCell>
										</TableRow>
									)}
								</Fragment>
							);
						})}
					</TableBody>
				</Table>
			)}
		</SettingsCard>
	);
}

function CallLogDetails({ log }: { log: CallLog }) {
	const { t } = useLocale();
	return (
		<div className='flex flex-col gap-3'>
			<DetailBlock label={t("Input")}>{formatJson(log.toolInput)}</DetailBlock>
			{!log.success && (
				<DetailBlock label={t("Error")} tone='destructive'>
					{formatJson(log.toolOutput)}
				</DetailBlock>
			)}
			{log.durationMs !== null && (
				<p className='text-[0.7rem] text-muted-foreground'><LocalizedText text={"Duration: "} />{log.durationMs}ms</p>
			)}
		</div>
	);
}

function DetailBlock({
	label,
	tone = 'default',
	children,
}: {
	label: string;
	tone?: 'default' | 'destructive';
	children: string;
}) {
	const isError = tone === 'destructive';
	return (
		<div>
			<p className={cn('text-[0.7rem] font-medium mb-1', isError ? 'text-destructive' : 'text-muted-foreground')}>
				{label}
			</p>
			<pre
				className={cn(
					'text-xs rounded p-2 overflow-x-auto whitespace-pre-wrap break-words',
					isError ? 'bg-destructive/10 text-destructive' : 'bg-muted',
				)}
			>
				<code>{children}</code>
			</pre>
		</div>
	);
}

function formatJson(value: unknown): string {
	if (value === undefined || value === null) {
		return '—';
	}
	if (typeof value === 'string') {
		return value;
	}
	try {
		return JSON.stringify(value, null, 2);
	} catch {
		return String(value);
	}
}

function formatRelativeTime(date: Date): string {
	const diff = Date.now() - new Date(date).getTime();
	const minutes = Math.floor(diff / 60_000);
	if (minutes < 1) {
		return 'now';
	}
	if (minutes < 60) {
		return `${minutes}m`;
	}
	const hours = Math.floor(minutes / 60);
	if (hours < 24) {
		return `${hours}h`;
	}
	return `${Math.floor(hours / 24)}d`;
}
