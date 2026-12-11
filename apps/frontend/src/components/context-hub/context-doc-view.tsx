import { TESTS_FOLDER } from '@nao/shared/test-paths';
import { requestWarehouseCredentials } from '@nao/shared/tools';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useBlocker, useNavigate } from '@tanstack/react-router';
import { CircleAlert, Plus } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useDefaultLayout } from 'react-resizable-panels';
import { SimpleTooltip } from '../ui/tooltip';
import { AddWarehouseConnection } from './add-warehouse-connection';
import type { ShownContextHubPage } from '@nao/backend/chat';
import type { Dispatch, SetStateAction } from 'react';
import type { ContextGraphViewState } from '@nao/shared/context-editor';

import type { SkillPage } from '@/components/context-hub/context-hub-skill-page';
import type { WarehouseConfigSummary } from '@/components/context-hub/warehouse-connection-credentials';
import type { ContextHubView } from '@/hooks/use-context-hub-view';
import type { ContextExplorerSearch, DocViewTestsPage } from '@/lib/context-explorer-search';
import type { ContextHubContent } from '@/lib/context-hub';
import type {
	PendingWarehouseConnectionDraft,
	WarehouseConnectionDraft,
	WarehouseConnectionSyncRun,
} from './add-warehouse-connection';
import { ContextGraphView } from '@/components/context-hub/context-graph-view';
import { ContextHubChatPanel, useContextHubChatPanelOpen } from '@/components/context-hub/context-hub-chat-panel';
import { ContextHubNavigator } from '@/components/context-hub/context-hub-navigator';
import { ContextHubOverview } from '@/components/context-hub/context-hub-overview';
import { ContextHubSkillPage, isSameSkillPage } from '@/components/context-hub/context-hub-skill-page';
import { ContextHubTestPage, ContextHubTestSuite } from '@/components/context-hub/context-hub-tests';
import { ContextHubViewMenu } from '@/components/context-hub/context-hub-view-menu';
import { ContextHubViewer } from '@/components/context-hub/context-hub-viewer';
import { DiscardChangesDialog } from '@/components/context-hub/discard-changes-dialog';
import { WarehouseConnectionCredentials } from '@/components/context-hub/warehouse-connection-credentials';
import { OpenEditorChatButton } from '@/components/editor-chat-panel';
import { NewSkillButton, NewSkillDialog, useNewSkillScope } from '@/components/personal-skills';
import { CloudSyncPanel } from '@/components/settings/cloud-sync';
import { ContextGitPanel } from '@/components/settings/context-git-panel';
import { ContextSidebar } from '@/components/settings/context-sidebar';
import { EditorTab, TabBar } from '@/components/settings/sortable-tabs';
import { Button } from '@/components/ui/button';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '@/components/ui/resizable';
import { Spinner } from '@/components/ui/spinner';
import { FileExplorerWorktreeProvider } from '@/contexts/file-explorer-worktree';
import { useRegisterOpenContextFileCallback } from '@/contexts/open-context-file-callback';
import { useContextChanges } from '@/hooks/use-context-changes';
import { useIsCloud } from '@/hooks/use-nao-mode';
import { usePermissions } from '@/hooks/use-permissions';
import { useTestSuite } from '@/hooks/use-upstream-context';
import { invalidateExplorerQueries } from '@/lib/context-explorer-queries';
import { getDocViewTestsPage } from '@/lib/context-explorer-search';
import {
	buildContextHubContent,
	findTableOfPath,
	getWarehouseConnectionLabels,
	groupTablesByLocation,
	matchesContextHubDoc,
	matchesContextHubTable,
	matchesContextHubTest,
} from '@/lib/context-hub';
import { useContextGraphEnabled } from '@/hooks/use-context-graph-enabled';
import { trpc } from '@/main';
import { useContextGraphView } from '@/stores/context-graph-view';

/** What the right column shows: a table or doc page, nothing, a change picked in the Changes tab, or the tests. */
type ViewerTarget =
	| { type: 'skill'; page: SkillPage }
	| { type: 'file'; path: string | null }
	| { type: 'diff'; path: string }
	| { type: 'tests'; runId?: string }
	| { type: 'test'; path: string; runId?: string }
	| { type: 'credentials'; connectionName: string }
	| { type: 'new-warehouse-connection' }
	| { type: 'close-new-warehouse-connection' }
	| { type: 'graph' };

/** A diff stays shown only while the URL points at the file it was opened over, so Back and Forward replace it. */
interface ShownDiff {
	path: string;
	requestedPath: string | null;
}

const PENDING_WAREHOUSE_CONNECTION_KEY_PREFIX = 'nao:pending-warehouse-connection:';

/**
 * The doc view of the Context Hub: the tables and docs the agent knows, by section, with a chat to edit them and the
 * tests that check them. It is laid out like the file tree, so switching between them keeps the same frame.
 */
export function ContextDocView({
	search: contextSearch,
	onSwitchView,
}: {
	search: ContextExplorerSearch;
	/** Absent for people who only get the doc view. */
	onSwitchView?: (view: ContextHubView, openPath: string | null) => void;
}) {
	const { isAdmin } = usePermissions();
	const isCloud = useIsCloud();
	const testsPage = getDocViewTestsPage(contextSearch);
	const isGraphEnabled = useContextGraphEnabled();
	const isGraphOpen = isGraphEnabled && contextSearch.graph === 'open' && !testsPage;
	const requestedPath = testsPage || isGraphOpen ? null : (contextSearch.path ?? null);
	const navigate = useNavigate();
	const queryClient = useQueryClient();
	const currentProject = useQuery(trpc.project.getCurrent.queryOptions());
	const [search, setSearch] = useState('');
	const [isDirty, setIsDirty] = useState(false);
	const [shownDiff, setShownDiff] = useState<ShownDiff | null>(null);
	const diffPath = shownDiff?.requestedPath === requestedPath ? shownDiff.path : null;
	const [pendingTarget, setPendingTarget] = useState<ViewerTarget | null>(null);
	const [isAddingWarehouseConnection, setIsAddingWarehouseConnection] = useState(false);
	const [warehouseConnectionDraft, setWarehouseConnectionDraftState] = useState<WarehouseConnectionDraft | null>(
		null,
	);
	const warehouseConnectionDraftProjectId = useRef<string | null>(null);
	const currentProjectId = currentProject.data?.id ?? null;
	useEffect(() => {
		if (!currentProjectId || warehouseConnectionDraftProjectId.current === currentProjectId) {
			return;
		}
		warehouseConnectionDraftProjectId.current = currentProjectId;
		setWarehouseConnectionDraftState(readPendingWarehouseConnection(currentProjectId));
	}, [currentProjectId]);
	useEffect(() => {
		if (!currentProjectId) {
			return;
		}
		const key = `${PENDING_WAREHOUSE_CONNECTION_KEY_PREFIX}${currentProjectId}`;
		const handleStorage = (event: StorageEvent) => {
			if (event.storageArea === localStorage && event.key === key) {
				setWarehouseConnectionDraftState(readPendingWarehouseConnection(currentProjectId));
			}
		};
		window.addEventListener('storage', handleStorage);
		return () => window.removeEventListener('storage', handleStorage);
	}, [currentProjectId]);
	const setWarehouseConnectionDraft = useCallback<Dispatch<SetStateAction<WarehouseConnectionDraft | null>>>(
		(update) => {
			setWarehouseConnectionDraftState((current) => {
				const next = typeof update === 'function' ? update(current) : update;
				writePendingWarehouseConnection(currentProjectId, next);
				return next;
			});
		},
		[currentProjectId],
	);
	const [isNewSkillOpen, setIsNewSkillOpen] = useState(false);
	const [newSkillScope, setNewSkillScope] = useNewSkillScope();
	const isSkillsLinkOpen = contextSearch.skills === 'open';
	const linkedSkillName = contextSearch.skill;
	const [skillPage, setSkillPage] = useState<SkillPage | null>(
		linkedSkillName ? { type: 'personal', name: linkedSkillName } : isSkillsLinkOpen ? { type: 'all' } : null,
	);
	const [isChatOpen, setIsChatOpen] = useContextHubChatPanelOpen();
	const changedFileCount = useContextChanges().changedFiles.data?.length ?? 0;
	const fileTree = useQuery(trpc.contextExplorer.getFileTree.queryOptions());
	const warehouseSummaries = useQuery({
		...trpc.project.getWarehouseConfigSummaries.queryOptions(),
		enabled: isCloud && isAdmin,
		refetchOnMount: 'always',
		refetchOnWindowFocus: 'always',
	});
	const content = useMemo(() => buildContextHubContent(fileTree.data?.entries ?? []), [fileTree.data]);
	const warehouseConnections = useMemo(() => warehouseSummaries.data ?? [], [warehouseSummaries.data]);
	const warehouseConnectionLabels = useMemo(
		() => getWarehouseConnectionLabels(warehouseConnections, content.tables),
		[warehouseConnections, content.tables],
	);
	const selectedWarehouseConnection =
		warehouseConnections.find((connection) => connection.name === contextSearch.connection) ?? null;
	const tables = useMemo(
		() => content.tables.filter((table) => matchesContextHubTable(table, search)),
		[content.tables, search],
	);
	const tableFolders = useMemo(() => groupTablesByLocation(tables, content.tables), [tables, content.tables]);
	const docs = useMemo(() => content.docs.filter((doc) => matchesContextHubDoc(doc, search)), [content.docs, search]);
	const allTests = useTestSuite().data?.tests;
	const tests = useMemo(() => allTests?.filter((test) => matchesContextHubTest(test, search)), [allTests, search]);
	const openPath = isKnownPath(content, requestedPath) ? requestedPath : null;
	const unlistedRequestedPath = fileTree.isSuccess && requestedPath !== openPath ? requestedPath : null;
	const selectedNavigatorPath = diffPath ? null : testsPage ? getTestsPagePath(testsPage) : openPath;
	const { defaultLayout, onLayoutChanged } = useDefaultLayout({ id: 'context-explorer', storage: localStorage });
	const isShowingTargetRef = useRef(false);
	const navigationBlocker = useBlocker({
		shouldBlockFn: ({ current, next }) => isDirty && !isShowingTargetRef.current && leavesOpenFile(current, next),
		enableBeforeUnload: isDirty,
		disabled: !isDirty,
		withResolver: true,
	});

	const clearConnectionSearch = () => {
		if (!contextSearch.connection) {
			return;
		}
		isShowingTargetRef.current = true;
		void navigate({
			to: '.',
			search: ({ connection: _, ...remainingSearch }: ContextExplorerSearch) => remainingSearch,
		}).finally(() => {
			isShowingTargetRef.current = false;
		});
	};
	const showTarget = (target: ViewerTarget) => {
		setIsDirty(false);
		if (target.type === 'new-warehouse-connection') {
			setWarehouseConnectionDraft((current) => current ?? { status: 'editing', provider: null });
			setIsAddingWarehouseConnection(true);
			return;
		}
		if (target.type === 'close-new-warehouse-connection') {
			setWarehouseConnectionDraft(null);
			setIsAddingWarehouseConnection(false);
			return;
		}
		setIsAddingWarehouseConnection(false);
		if (target.type === 'credentials') {
			setSkillPage(null);
			setShownDiff(null);
			isShowingTargetRef.current = true;
			void navigate({ to: '.', search: { connection: target.connectionName } }).finally(() => {
				isShowingTargetRef.current = false;
			});
			return;
		}
		if (target.type === 'skill') {
			setSkillPage(target.page);
			clearConnectionSearch();
			return;
		}
		setSkillPage(null);
		if (target.type === 'diff') {
			setShownDiff({ path: target.path, requestedPath });
			clearConnectionSearch();
			return;
		}
		setShownDiff(null);
		isShowingTargetRef.current = true;
		void navigate({ to: '.', search: toTargetSearch(target) }).finally(() => {
			isShowingTargetRef.current = false;
		});
	};

	const requestTarget = (target: ViewerTarget) => {
		if (isDirty) {
			setPendingTarget(target);
			return;
		}
		showTarget(target);
	};

	const openFile = (path: string) => requestTarget({ type: 'file', path });
	const openSkillPage = (page: SkillPage) => requestTarget({ type: 'skill', page });
	const openTests = (runId?: string) => requestTarget({ type: 'tests', runId });
	const openTest = (path: string, runId?: string) => requestTarget({ type: 'test', path, runId });
	const openWarehouseConnection = (connectionName: string) => requestTarget({ type: 'credentials', connectionName });
	const openNewWarehouseConnection = () => requestTarget({ type: 'new-warehouse-connection' });

	useEffect(() => {
		if (warehouseConnectionDraft?.status === 'syncing') {
			setIsAddingWarehouseConnection(true);
		}
	}, [warehouseConnectionDraft]);
	const previousConnectionSearchRef = useRef(contextSearch.connection);
	useEffect(() => {
		if (previousConnectionSearchRef.current !== contextSearch.connection) {
			setIsAddingWarehouseConnection(false);
			previousConnectionSearchRef.current = contextSearch.connection;
		}
	}, [contextSearch.connection]);
	const isGraphShown = isGraphOpen && !skillPage && diffPath === null;
	const graphView = useContextGraphView();
	const openGraph = () => requestTarget({ type: 'graph' });

	useRegisterOpenContextFileCallback(openFile, [openFile]);

	useEffect(() => {
		if (isSkillsLinkOpen) {
			setSkillPage({ type: 'all' });
		}
	}, [isSkillsLinkOpen]);

	/** Back and Forward follow the link: leaving the skill it named closes that skill, unless another page replaced it. */
	const previousLinkedSkillNameRef = useRef(linkedSkillName);
	useEffect(() => {
		const previousName = previousLinkedSkillNameRef.current;
		previousLinkedSkillNameRef.current = linkedSkillName;
		if (linkedSkillName) {
			setSkillPage({ type: 'personal', name: linkedSkillName });
		} else if (previousName) {
			setSkillPage((current) =>
				isSameSkillPage(current, { type: 'personal', name: previousName }) ? null : current,
			);
		}
	}, [linkedSkillName]);

	useEffect(() => {
		if (unlistedRequestedPath && onSwitchView) {
			onSwitchView('files', unlistedRequestedPath);
		}
	}, [unlistedRequestedPath, onSwitchView]);

	useEffect(() => {
		if (requestedPath || contextSearch.test || contextSearch.testRun || contextSearch.tests) {
			setIsDirty(false);
		}
	}, [requestedPath, contextSearch.test, contextSearch.testRun, contextSearch.tests]);

	const refreshChanges = async () => {
		setShownDiff(null);
		await invalidateExplorerQueries(queryClient);
	};

	const handleRepositoryChanged = () => showTarget({ type: 'file', path: null });

	return (
		<FileExplorerWorktreeProvider
			value={{ hasUnsavedFileChanges: isDirty, onRepositoryChanged: handleRepositoryChanged }}
		>
			<div className='relative flex min-h-0 min-w-0 flex-1 overflow-hidden'>
				<ResizablePanelGroup
					orientation='horizontal'
					className='min-h-0 flex-1'
					defaultLayout={defaultLayout ?? { tree: 1.1, viewer: 5 }}
					onLayoutChanged={onLayoutChanged}
				>
					<ResizablePanel id='tree' minSize={180}>
						<ContextSidebar
							filesLabel='Context'
							onSelectFiles={() => requestTarget({ type: 'file', path: null })}
							changeCount={changedFileCount}
							sync={isCloud ? <CloudSyncPanel isAdmin={isAdmin} /> : undefined}
							viewMenu={
								<div className='flex shrink-0 items-center gap-0.5'>
									<OpenEditorChatButton
										isOpen={isChatOpen}
										isCompact
										onOpen={() => setIsChatOpen(true)}
									/>
									{onSwitchView && (
										<ContextHubViewMenu
											view='docs'
											isDirty={isDirty}
											onSwitchView={(view) => onSwitchView(view, openPath)}
										/>
									)}
								</div>
							}
							files={
								fileTree.isLoading ? (
									<div className='flex h-32 items-center justify-center'>
										<Spinner />
									</div>
								) : fileTree.isError ? (
									<div className='flex h-32 flex-col items-center justify-center gap-2 text-sm text-muted-foreground'>
										<p>Failed to load the context</p>
										<Button variant='outline' size='sm' onClick={() => fileTree.refetch()}>
											Retry
										</Button>
									</div>
								) : (
									<ContextHubNavigator
										tableFolders={tableFolders}
										docs={docs}
										tests={tests}
										search={search}
										selectedPath={skillPage ? null : selectedNavigatorPath}
										onSearchChange={setSearch}
										onOpenFile={openFile}
										onOpenTests={() => openTests()}
										onOpenTest={openTest}
										onNewSkill={() => setIsNewSkillOpen(true)}
										skillPage={skillPage}
										onOpenSkillPage={openSkillPage}
										onOpenWarehouseCredentials={
											isAdmin && warehouseConnections[0]
												? () => openWarehouseConnection(warehouseConnections[0].name)
												: undefined
										}
										isGraphOpen={isGraphShown}
										onOpenGraph={isGraphEnabled ? openGraph : undefined}
									/>
								)
							}
							changes={
								!fileTree.data?.isManagedRepository ? (
									<ContextGitPanel
										selectedDiffPath={diffPath}
										selectedUpstreamDiffPath={null}
										hasUnsavedFileChanges={isDirty}
										onViewDiff={(path) => requestTarget({ type: 'diff', path })}
										onCommitted={refreshChanges}
										onDiscarded={refreshChanges}
										onDiscardAll={refreshChanges}
										onRepositoryChanged={handleRepositoryChanged}
										onOpenTests={() => openTests()}
									/>
								) : undefined
							}
						/>
					</ResizablePanel>

					<ResizableSeparator />

					<ResizablePanel id='viewer' minSize={300}>
						<div className='h-full bg-background'>
							{selectedWarehouseConnection ? (
								<WarehouseConnectionPage
									connections={warehouseConnections}
									connectionLabels={warehouseConnectionLabels}
									selectedConnection={selectedWarehouseConnection}
									draft={warehouseConnectionDraft}
									isAddingConnection={isAddingWarehouseConnection}
									onSelectConnection={openWarehouseConnection}
									onSelectNewConnection={openNewWarehouseConnection}
									onCloseNewConnection={() =>
										requestTarget({ type: 'close-new-warehouse-connection' })
									}
									onDraftChange={setWarehouseConnectionDraft}
									onDirtyChange={setIsDirty}
								/>
							) : skillPage ? (
								<ContextHubSkillPage
									page={skillPage}
									onOpenPage={openSkillPage}
									onDirtyChange={setIsDirty}
									onOpenFile={openFile}
									newSkillAction={
										<NewSkillButton
											scope={newSkillScope}
											canCreateTeamSkill
											onScopeChange={setNewSkillScope}
											onCreate={() => setIsNewSkillOpen(true)}
										/>
									}
								/>
							) : diffPath === null && isGraphOpen ? (
								<ContextGraphView search={search} onOpenFile={openFile} />
							) : diffPath === null && testsPage?.type === 'test' ? (
								<ContextHubTestPage
									key={testsPage.path}
									testPath={testsPage.path}
									selectedRunId={contextSearch.testRun ?? null}
									onSelectRun={(runId) => showTarget({ ...testsPage, runId: runId ?? undefined })}
									onOpenSuite={() => showTarget({ type: 'tests' })}
									onOpenSuiteRun={(runId) => showTarget({ type: 'tests', runId })}
									onEditFile={onSwitchView && (() => onSwitchView('files', testsPage.path))}
								/>
							) : diffPath === null && testsPage?.type === 'suite' ? (
								<ContextHubTestSuite
									selectedRunId={contextSearch.testRun ?? null}
									onSelectRun={(runId) => showTarget({ type: 'tests', runId: runId ?? undefined })}
									onOpenTest={openTest}
								/>
							) : openPath || diffPath ? (
								<ContextHubViewer
									table={findTableOfPath(content.tables, openPath)}
									doc={content.docs.find((doc) => doc.path === openPath) ?? null}
									path={openPath}
									diffPath={diffPath}
									isDirty={isDirty}
									isManagedRepository={fileTree.data?.isManagedRepository === true}
									onOpenFile={openFile}
									onDirtyChange={setIsDirty}
								/>
							) : (
								<ContextHubOverview
									content={content}
									onOpenFile={openFile}
									onNewSkill={() => setIsNewSkillOpen(true)}
								/>
							)}
						</div>
					</ResizablePanel>
				</ResizablePanelGroup>
				<ContextHubChatPanel
					shown={
						isGraphShown
							? toShownGraphPage(graphView)
							: getShownPage({ skillPage, diffPath, testsPage, testRun: contextSearch.testRun, openPath })
					}
					isOpen={isChatOpen}
					onOpenChange={setIsChatOpen}
					onShowGraph={() => {
						if (!isGraphShown) {
							openGraph();
						}
					}}
				/>

				<NewSkillDialog
					open={isNewSkillOpen}
					scope={newSkillScope}
					canCreateTeamSkill
					onScopeChange={setNewSkillScope}
					onClose={() => setIsNewSkillOpen(false)}
					onCreated={(skill) =>
						skill.scope === 'personal'
							? openSkillPage({ type: 'personal', name: skill.name })
							: openFile(skill.path)
					}
				/>
				<DiscardChangesDialog
					open={pendingTarget !== null || navigationBlocker.status === 'blocked'}
					onKeepEditing={() => {
						setPendingTarget(null);
						if (navigationBlocker.status === 'blocked') {
							navigationBlocker.reset();
						}
					}}
					onDiscard={() => {
						setIsDirty(false);
						if (navigationBlocker.status === 'blocked') {
							navigationBlocker.proceed();
							return;
						}
						if (pendingTarget) {
							showTarget(pendingTarget);
							setPendingTarget(null);
						}
					}}
				/>
			</div>
		</FileExplorerWorktreeProvider>
	);
}

function WarehouseConnectionPage({
	connections,
	connectionLabels,
	selectedConnection,
	draft,
	isAddingConnection,
	onSelectConnection,
	onSelectNewConnection,
	onCloseNewConnection,
	onDraftChange,
	onDirtyChange,
}: {
	connections: WarehouseConfigSummary[];
	connectionLabels: ReadonlyMap<string, string>;
	selectedConnection: WarehouseConfigSummary;
	draft: WarehouseConnectionDraft | null;
	isAddingConnection: boolean;
	onSelectConnection: (connectionName: string) => void;
	onSelectNewConnection: () => void;
	onCloseNewConnection: () => void;
	onDraftChange: Dispatch<SetStateAction<WarehouseConnectionDraft | null>>;
	onDirtyChange: (isDirty: boolean) => void;
}) {
	const queryClient = useQueryClient();
	const pendingConnection = draft?.status === 'syncing' ? draft : null;
	const syncState = useQuery({
		...trpc.projectSync.getStatus.queryOptions(),
		enabled: pendingConnection !== null && pendingConnection.syncRunId !== null,
		refetchInterval: (query) => {
			const run = query.state.data?.run;
			return pendingConnection &&
				pendingConnection.syncRunId !== null &&
				(run?.id !== pendingConnection.syncRunId || run.status === 'queued' || run.status === 'running')
				? 1000
				: false;
		},
	});
	const syncRun =
		pendingConnection && syncState.data?.run?.id === pendingConnection.syncRunId
			? (syncState.data.run as WarehouseConnectionSyncRun)
			: null;
	const completedRunId = useRef<string | null>(null);
	useEffect(() => {
		if (!pendingConnection || pendingConnection.syncRunId === null) {
			return;
		}
		const runId = pendingConnection.syncRunId;
		const latestRun = syncState.data?.run;
		const runSucceeded = latestRun?.id === runId && latestRun.status === 'succeeded';
		const runWasSuperseded =
			syncState.isSuccess && syncState.isFetchedAfterMount && !syncState.isFetching && latestRun?.id !== runId;
		if ((!runSucceeded && !runWasSuperseded) || completedRunId.current === runId) {
			return;
		}
		completedRunId.current = runId;
		const shouldOpenConnection = isAddingConnection;
		void invalidateExplorerQueries(queryClient).finally(() => {
			onDraftChange(null);
			if (shouldOpenConnection) {
				onSelectConnection(pendingConnection.connectionName);
			}
		});
	}, [
		isAddingConnection,
		onDraftChange,
		onSelectConnection,
		pendingConnection,
		queryClient,
		syncState.data?.run,
		syncState.isFetchedAfterMount,
		syncState.isFetching,
		syncState.isSuccess,
	]);

	const visibleConnections = pendingConnection
		? connections.filter((connection) => connection.name !== pendingConnection.connectionName)
		: connections;
	const pendingStatus =
		pendingConnection?.syncRunId === null
			? 'Sync failed'
			: syncRun?.status === 'failed'
				? 'Sync failed'
				: syncRun?.status === 'cancelled'
					? 'Sync cancelled'
					: syncRun?.status === 'completed_with_errors'
						? 'Sync completed with errors'
						: 'Syncing';
	const pendingFailed =
		pendingConnection?.syncRunId === null ||
		syncRun?.status === 'failed' ||
		syncRun?.status === 'cancelled' ||
		syncRun?.status === 'completed_with_errors';

	return (
		<div className='flex h-full flex-col'>
			<TabBar label='Warehouse connections'>
				{visibleConnections.map((connection) => (
					<EditorTab
						key={connection.name}
						label={connectionLabels.get(connection.name) ?? connection.name}
						description={getWarehouseProviderLabel(connection.provider)}
						isActive={!isAddingConnection && connection.name === selectedConnection.name}
						onSelect={() => onSelectConnection(connection.name)}
					/>
				))}
				{draft && (
					<EditorTab
						label={draft.status === 'syncing' ? draft.connectionName : 'New connection'}
						description={draft.status === 'syncing' ? pendingStatus : undefined}
						leading={
							draft.status === 'syncing' ? (
								pendingFailed ? (
									<CircleAlert className='size-3.5 text-destructive' />
								) : (
									<Spinner className='size-3.5 text-violet opacity-100' />
								)
							) : undefined
						}
						isActive={isAddingConnection}
						onSelect={onSelectNewConnection}
						onClose={draft.status === 'editing' ? onCloseNewConnection : undefined}
					/>
				)}
				{draft === null && (
					<SimpleTooltip content='Add warehouse connection'>
						<Button
							type='button'
							variant='ghost'
							size='icon-xs'
							aria-label='Add warehouse connection'
							onClick={onSelectNewConnection}
						>
							<Plus />
						</Button>
					</SimpleTooltip>
				)}
			</TabBar>
			<div className='min-h-0 flex-1 overflow-y-auto'>
				<div className='w-full max-w-4xl px-8 py-8'>
					{isAddingConnection && draft ? (
						<AddWarehouseConnection
							configHash={selectedConnection.configHash}
							draft={draft}
							syncRun={syncRun}
							syncError={syncState.error?.message ?? null}
							onDraftChange={onDraftChange}
							onDirtyChange={onDirtyChange}
						/>
					) : (
						<WarehouseConnectionCredentials summary={selectedConnection} onDirtyChange={onDirtyChange} />
					)}
				</div>
			</div>
		</div>
	);
}

function getWarehouseProviderLabel(provider: string | null): string {
	if (!provider) {
		return 'Database';
	}
	const labels: Record<string, string> = requestWarehouseCredentials.WAREHOUSE_PROVIDER_LABELS;
	return labels[provider] ?? provider;
}

function readPendingWarehouseConnection(projectId: string): PendingWarehouseConnectionDraft | null {
	try {
		const stored = localStorage.getItem(`${PENDING_WAREHOUSE_CONNECTION_KEY_PREFIX}${projectId}`);
		if (!stored) {
			return null;
		}
		const value: unknown = JSON.parse(stored);
		return isPendingWarehouseConnection(value) ? value : null;
	} catch {
		return null;
	}
}

function writePendingWarehouseConnection(projectId: string | null, draft: WarehouseConnectionDraft | null): void {
	if (!projectId) {
		return;
	}
	const key = `${PENDING_WAREHOUSE_CONNECTION_KEY_PREFIX}${projectId}`;
	try {
		if (draft?.status === 'syncing') {
			localStorage.setItem(
				key,
				JSON.stringify({
					status: draft.status,
					provider: draft.provider,
					connectionName: draft.connectionName,
					syncRunId: draft.syncRunId,
				}),
			);
		} else {
			localStorage.removeItem(key);
		}
	} catch {
		return;
	}
}

function isPendingWarehouseConnection(value: unknown): value is PendingWarehouseConnectionDraft {
	if (typeof value !== 'object' || value === null) {
		return false;
	}
	const pending = value as Record<string, unknown>;
	return (
		pending.status === 'syncing' &&
		typeof pending.provider === 'string' &&
		(requestWarehouseCredentials.PROVIDERS as readonly string[]).includes(pending.provider) &&
		typeof pending.connectionName === 'string' &&
		(pending.syncRunId === null || typeof pending.syncRunId === 'string')
	);
}

function toTargetSearch(
	target: Exclude<
		ViewerTarget,
		{
			type: 'close-new-warehouse-connection' | 'credentials' | 'diff' | 'new-warehouse-connection' | 'skill';
		}
	>,
): ContextExplorerSearch {
	switch (target.type) {
		case 'file':
			return { path: target.path ?? undefined };
		case 'tests':
			return { tests: 'open', testRun: target.runId };
		case 'test':
			return { test: target.path, testRun: target.runId };
		case 'graph':
			return { graph: 'open' };
	}
}

/** What the viewer shows, in the order it picks it, for the chat beside the hub to know what the user looks at. */
function getShownPage({
	skillPage,
	diffPath,
	testsPage,
	testRun,
	openPath,
}: {
	skillPage: SkillPage | null;
	diffPath: string | null;
	testsPage: DocViewTestsPage | null;
	testRun: string | undefined;
	openPath: string | null;
}): ShownContextHubPage {
	if (skillPage) {
		return toShownSkillPage(skillPage);
	}
	if (diffPath) {
		return { type: 'change', path: diffPath };
	}
	if (testsPage?.type === 'test') {
		return { type: 'test', path: testsPage.path, runId: testRun ?? null };
	}
	if (testsPage?.type === 'suite') {
		return { type: 'tests', runId: testRun ?? null };
	}
	return openPath ? { type: 'file', path: openPath } : { type: 'overview' };
}

function toShownGraphPage({ lens, colorMode, signal, selectedId }: ContextGraphViewState): ShownContextHubPage {
	return { type: 'graph', lens, colorMode, signal, selectedId };
}

function toShownSkillPage(page: SkillPage): ShownContextHubPage {
	switch (page.type) {
		case 'all':
			return { type: 'skills' };
		case 'personal':
			return { type: 'personal-skill', name: page.name };
		case 'request':
			return { type: 'share-request', id: page.id };
	}
}

/** The tests are not files of the context, so the navigator marks them by their place in the tests folder. */
function getTestsPagePath(testsPage: DocViewTestsPage): string {
	return testsPage.type === 'test' ? testsPage.path : `/${TESTS_FOLDER}`;
}

/** Back and Forward move between editable targets through the search. */
function leavesOpenFile(
	current: { pathname: string; search: object },
	next: { pathname: string; search: object },
): boolean {
	return (
		current.pathname !== next.pathname ||
		getSearchPath(current.search) !== getSearchPath(next.search) ||
		getSearchConnection(current.search) !== getSearchConnection(next.search)
	);
}

function getSearchPath(search: object): unknown {
	return 'path' in search ? search.path : undefined;
}

function getSearchConnection(search: object): unknown {
	return 'connection' in search ? search.connection : undefined;
}

/** Only the tables and docs the hub lists open in it, so a link to another context file shows nothing. */
function isKnownPath(content: ContextHubContent, path: string | null): path is string {
	return (
		path !== null &&
		(content.docs.some((doc) => doc.path === path) || findTableOfPath(content.tables, path) !== null)
	);
}
