import { useMutation } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ChevronRight, RefreshCw } from 'lucide-react';
import { useEffect, useState } from 'react';
import { SettingsCard } from '../ui/settings-card';
import type { ReactNode } from 'react';
import type { McpServerStatus, McpToolSummary } from '@nao/shared';
import { useMcpConnect } from '@/components/mcp-connection-row';
import { McpServerIcon } from '@/components/mcp-server-icon';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { useMcpContext } from '@/contexts/mcp';
import { getMcpConnectionName } from '@/lib/mcp-connection';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface Props {
	isAdmin: boolean;
}

type ToolCategory = 'read-only' | 'write' | 'delete' | 'unknown';

const CATEGORY_ORDER: ToolCategory[] = ['read-only', 'write', 'delete', 'unknown'];

const CATEGORY_LABEL: Record<ToolCategory, { group: string; verb: string }> = {
	'read-only': { group: 'Read', verb: 'read' },
	write: { group: 'Create and edit', verb: 'edit' },
	delete: { group: 'Delete', verb: 'delete' },
	unknown: { group: 'Other', verb: 'more' },
};

const READ_ONLY_VERBS = new Set([
	'get',
	'list',
	'read',
	'fetch',
	'search',
	'query',
	'find',
	'describe',
	'show',
	'view',
	'retrieve',
	'count',
	'lookup',
	'scan',
	'export',
	'download',
	'preview',
	'inspect',
	'check',
	'browse',
	'explore',
]);

const WRITE_VERBS = new Set([
	'create',
	'update',
	'write',
	'set',
	'add',
	'insert',
	'put',
	'patch',
	'post',
	'upsert',
	'edit',
	'modify',
	'append',
	'rename',
	'move',
	'copy',
	'enable',
	'disable',
	'send',
	'run',
	'execute',
	'exec',
	'trigger',
	'start',
	'stop',
	'restart',
	'import',
	'upload',
	'sync',
	'refresh',
	'save',
	'publish',
	'schedule',
	'assign',
	'apply',
	'generate',
	'register',
	'submit',
	'duplicate',
]);

const DELETE_VERBS = new Set([
	'delete',
	'remove',
	'drop',
	'purge',
	'destroy',
	'clear',
	'truncate',
	'revoke',
	'uninstall',
	'cancel',
	'unregister',
	'deregister',
]);

/** What the server declares wins; a tool it says can write is never shown as one that only reads. */
const categorizeTool = ({ name, readOnly }: McpToolSummary): ToolCategory => {
	if (readOnly) {
		return 'read-only';
	}
	const category = categorizeByName(name);
	return readOnly === false && category === 'read-only' ? 'write' : category;
};

const categorizeByName = (name: string): ToolCategory => {
	const tokens = name
		.replace(/([a-z0-9])([A-Z])/g, '$1 $2')
		.split(/[^a-zA-Z0-9]+/)
		.map((token) => token.toLowerCase())
		.filter(Boolean);

	for (const token of tokens) {
		if (DELETE_VERBS.has(token)) {
			return 'delete';
		}
		if (WRITE_VERBS.has(token)) {
			return 'write';
		}
		if (READ_ONLY_VERBS.has(token)) {
			return 'read-only';
		}
	}
	return 'unknown';
};

const groupToolsByCategory = (tools: McpToolSummary[]): { category: ToolCategory; tools: McpToolSummary[] }[] => {
	const groups = new Map<ToolCategory, McpToolSummary[]>();
	for (const tool of tools) {
		const category = categorizeTool(tool);
		const existing = groups.get(category) ?? [];
		existing.push(tool);
		groups.set(category, existing);
	}

	return CATEGORY_ORDER.filter((category) => groups.has(category)).map((category) => ({
		category,
		tools: groups.get(category)!.sort((a, b) => a.name.localeCompare(b.name)),
	}));
};

type ServerIssue = 'failing' | 'sign-in' | 'untested';

export function McpSettings({ isAdmin }: Props) {
	const { servers, configError, refresh } = useMcpContext();
	const discoverAll = useMutation(trpc.mcp.discover.mutationOptions({ onSuccess: () => refresh() }));

	useEffect(() => {
		refresh();
	}, [refresh]);

	return (
		<SettingsCard
			title='MCP servers'
			description={
				<>
					What your agent can use, and what it may do in each one. Connect your own accounts in{' '}
					<Link to='/settings/connectors' className='underline underline-offset-2 hover:text-foreground'>
						Connectors
					</Link>
					.
				</>
			}
			action={
				isAdmin &&
				!!servers?.length && (
					<Button
						onClick={() => discoverAll.mutate()}
						isLoading={discoverAll.isPending}
						disabled={discoverAll.isPending}
						variant='secondary'
						size='sm'
					>
						Refresh all
					</Button>
				)
			}
			divide
		>
			{configError && (
				<div className='rounded-md border border-red-500/30 bg-red-500/10 px-3 py-2 text-sm text-red-600'>
					<p className='font-medium'>Could not read agent/mcps/mcp.json</p>
					<p className='mt-1 break-words font-mono text-xs'>{configError}</p>
				</div>
			)}
			{servers === undefined && <p className='text-sm text-muted-foreground'>Loading MCP servers...</p>}
			{servers?.length === 0 && !configError && (
				<div className='py-4 text-center text-sm text-muted-foreground'>
					<p className='mb-1 font-medium text-foreground'>No MCP servers yet</p>
					<p>
						Add them in <code>agent/mcps/mcp.json</code> in your project&apos;s context folder.
					</p>
				</div>
			)}
			{servers?.map((server) => (
				<ServerRow key={server.name} server={server} isAdmin={isAdmin} />
			))}
		</SettingsCard>
	);
}

function ServerRow({ server, isAdmin }: { server: McpServerStatus; isAdmin: boolean }) {
	const { refresh } = useMcpContext();
	const [isExpanded, setIsExpanded] = useState(false);
	const setServerEnabled = useMutation(trpc.mcp.setServerEnabled.mutationOptions({ onSuccess: () => refresh() }));
	const issue = getServerIssue(server);
	const name = getMcpConnectionName(server.name);

	return (
		<div className='flex flex-col'>
			<div className='flex items-center gap-3 py-1'>
				<button
					type='button'
					aria-expanded={isExpanded}
					onClick={() => setIsExpanded(!isExpanded)}
					className={cn(
						'flex min-w-0 flex-1 cursor-pointer items-center gap-3 text-left',
						!server.enabled && 'opacity-50',
					)}
				>
					<ExpandChevron isExpanded={isExpanded} />
					<span className='flex size-8 shrink-0 items-center justify-center rounded-lg border bg-background'>
						<McpServerIcon server={server.name} className='size-4' />
					</span>
					<span className='min-w-0 flex-1'>
						<span className='block truncate text-sm font-medium text-foreground'>{name}</span>
						<ServerStatusLine server={server} issue={issue} />
					</span>
					{server.toolCount > 0 && issue !== 'failing' && (
						<span className='shrink-0 text-right text-xs text-muted-foreground max-sm:hidden'>
							<span className='block text-foreground'>{describeAccess(server.tools)}</span>
							{countEnabled(server.tools)}
						</span>
					)}
				</button>
				{server.enabled && issue && <FixIssueButton server={server} issue={issue} isAdmin={isAdmin} />}
				{isAdmin && (
					<Switch
						aria-label={`Let the agent use ${name}`}
						checked={server.enabled}
						disabled={setServerEnabled.isPending}
						onCheckedChange={(enabled) => setServerEnabled.mutate({ serverName: server.name, enabled })}
					/>
				)}
			</div>
			{isExpanded && <ServerDetails server={server} isAdmin={isAdmin} />}
		</div>
	);
}

function ServerStatusLine({ server, issue }: { server: McpServerStatus; issue: ServerIssue | null }) {
	if (!server.enabled) {
		return <span className='block text-xs text-muted-foreground'>Off for everyone</span>;
	}
	if (!issue) {
		return <span className='block truncate text-xs text-muted-foreground'>{describeSignIn(server)}</span>;
	}
	const isFailing = issue === 'failing';
	const labels: Record<ServerIssue, string> = {
		failing: `Not responding: ${server.error}`,
		'sign-in': 'Sign in once so nao can list its tools',
		untested: 'Not tested yet',
	};
	return (
		<span
			title={isFailing ? server.error : undefined}
			className={cn(
				'flex items-center gap-1.5 text-xs',
				isFailing ? 'text-red-600 dark:text-red-400' : 'text-amber-600 dark:text-amber-500',
			)}
		>
			<span className='size-1.5 shrink-0 rounded-full bg-current' />
			<span className='truncate'>{labels[issue]}</span>
		</span>
	);
}

function FixIssueButton({ server, issue, isAdmin }: { server: McpServerStatus; issue: ServerIssue; isAdmin: boolean }) {
	const { connect, isConnecting, error } = useMcpConnect(server);
	const { discover, isDiscovering } = useDiscoverServer(server);
	if (issue === 'sign-in') {
		return (
			<>
				{error && (
					<span title={error} className='max-w-56 truncate text-xs text-red-600 dark:text-red-400'>
						{error}
					</span>
				)}
				<Button variant='outline' size='sm' className='rounded-full' isLoading={isConnecting} onClick={connect}>
					Sign in
				</Button>
			</>
		);
	}
	return isAdmin || server.toolCount === 0 ? (
		<Button variant='outline' size='sm' className='rounded-full' isLoading={isDiscovering} onClick={discover}>
			{issue === 'failing' ? 'Try again' : 'Test'}
		</Button>
	) : null;
}

function ServerDetails({ server, isAdmin }: { server: McpServerStatus; isAdmin: boolean }) {
	const { discover, isDiscovering } = useDiscoverServer(server);

	return (
		<div className='mb-2 ml-6 mt-2 flex flex-col gap-3'>
			{server.tools.length > 0 && (
				<div className='divide-y rounded-lg border'>
					{groupToolsByCategory(server.tools).map(({ category, tools }) => (
						<ToolGroup
							key={category}
							label={CATEGORY_LABEL[category].group}
							server={server}
							tools={tools}
							isAdmin={isAdmin}
						/>
					))}
				</div>
			)}
			<div className='flex items-center justify-between gap-4 text-xs text-muted-foreground'>
				<span className='truncate'>
					<code>{server.name}</code> in agent/mcps/mcp.json
					{server.tools.length > 0 &&
						'. Tools are grouped by what the server declares, or else by their name.'}
				</span>
				{isAdmin && (
					<Button variant='ghost' size='sm' onClick={discover} disabled={isDiscovering}>
						<RefreshCw className={cn('size-3.5', isDiscovering && 'animate-spin')} />
						Refresh tools
					</Button>
				)}
			</div>
		</div>
	);
}

function ToolGroup({
	label,
	server,
	tools,
	isAdmin,
}: {
	label: string;
	server: McpServerStatus;
	tools: McpToolSummary[];
	isAdmin: boolean;
}) {
	const { refresh } = useMcpContext();
	const [isExpanded, setIsExpanded] = useState(false);
	const setToolsEnabled = useMutation(trpc.mcp.setToolsEnabled.mutationOptions({ onSuccess: () => refresh() }));
	const renderSwitch = (name: string, targets: McpToolSummary[]): ReactNode =>
		isAdmin && (
			<Switch
				aria-label={name}
				checked={targets.every((tool) => tool.enabled)}
				disabled={!server.enabled || setToolsEnabled.isPending}
				onCheckedChange={(enabled) =>
					setToolsEnabled.mutate({
						serverName: server.name,
						toolNames: targets.map((tool) => tool.name),
						enabled,
					})
				}
			/>
		);

	return (
		<div className='px-3 py-2'>
			<div className='flex items-center gap-3'>
				<button
					type='button'
					aria-expanded={isExpanded}
					onClick={() => setIsExpanded(!isExpanded)}
					className='flex min-w-0 flex-1 cursor-pointer items-center gap-2 text-left text-sm'
				>
					<ExpandChevron isExpanded={isExpanded} />
					<span className='shrink-0 font-medium'>{label}</span>
					<span className='truncate text-xs text-muted-foreground'>{countEnabled(tools)}</span>
				</button>
				{renderSwitch(label, tools)}
			</div>
			{isExpanded && (
				<div className='mt-2 flex flex-col gap-2 pl-5.5'>
					{tools.map((tool) => (
						<div key={tool.name} className='flex items-start justify-between gap-4'>
							<div className='min-w-0'>
								<p className={cn('text-sm', !tool.enabled && 'text-muted-foreground')}>{tool.name}</p>
								{tool.description && (
									<p className='line-clamp-2 text-xs text-muted-foreground' title={tool.description}>
										{tool.description}
									</p>
								)}
							</div>
							{renderSwitch(tool.name, [tool])}
						</div>
					))}
				</div>
			)}
		</div>
	);
}

function ExpandChevron({ isExpanded }: { isExpanded: boolean }) {
	return (
		<ChevronRight
			className={cn(
				'size-3.5 shrink-0 text-muted-foreground transition-transform duration-200',
				isExpanded && 'rotate-90',
			)}
		/>
	);
}

const useDiscoverServer = (server: McpServerStatus) => {
	const { refresh } = useMcpContext();
	const discovery = useMutation(trpc.mcp.discoverServer.mutationOptions({ onSuccess: () => refresh() }));
	return { discover: () => discovery.mutate({ serverName: server.name }), isDiscovering: discovery.isPending };
};

const isWaitingForConnection = (server: McpServerStatus): boolean =>
	!!server.error && /connection required/i.test(server.error);

/** What stops the server from working for the team; the admin's own missing sign-in is not an issue once tools are known. */
const getServerIssue = (server: McpServerStatus): ServerIssue | null => {
	if (server.error && !isWaitingForConnection(server)) {
		return 'failing';
	}
	if (server.toolCount > 0) {
		return null;
	}
	if (server.oauth && !server.oauthConnected) {
		return 'sign-in';
	}
	return server.connectionOk ? null : 'untested';
};

const describeSignIn = (server: McpServerStatus): string => {
	if (!server.oauth) {
		return 'Shared, no sign-in needed';
	}
	const count = server.connectedUserCount ?? 0;
	return `${count} ${count === 1 ? 'person' : 'people'} connected with their own account`;
};

const describeAccess = (tools: McpToolSummary[]): string => {
	const verbs = groupToolsByCategory(tools.filter((tool) => tool.enabled)).map(
		({ category }) => CATEGORY_LABEL[category].verb,
	);
	if (verbs.length === 0) {
		return 'No access';
	}
	if (verbs.length === 1 && verbs[0] === 'read') {
		return 'Can only read';
	}
	return `Can ${new Intl.ListFormat('en-GB').format(verbs)}`;
};

const countEnabled = (tools: McpToolSummary[]): string => {
	const enabledCount = tools.filter((tool) => tool.enabled).length;
	const unit = tools.length === 1 ? 'tool' : 'tools';
	return enabledCount === tools.length ? `${tools.length} ${unit}` : `${enabledCount} of ${tools.length} ${unit} on`;
};
