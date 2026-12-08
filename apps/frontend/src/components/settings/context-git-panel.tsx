import { formatLocaleText } from '@/contexts/locale.provider';
import { LocalizedText, useLocale } from '@/contexts/locale.provider';
import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useNavigate } from '@tanstack/react-router';
import { FlaskConical, GitPullRequest, PenLine, RefreshCw, Undo2 } from 'lucide-react';
import type { ReactNode } from 'react';
import type { ContextChangedFile } from '@nao/shared/types';

import type { ChangesRunResult, ChangesRunSource } from '@/hooks/use-latest-changes-run';
import { ChangedFileList } from '@/components/settings/changed-file-list';
import { ChangesSection } from '@/components/settings/changes-section';
import { CommitComposer } from '@/components/settings/commit-composer';
import {
	ContextWorktreeUpdateDialog,
	isDirtyWorktreeConflict,
} from '@/components/settings/context-worktree-update-dialog';
import { OutgoingCommits } from '@/components/settings/outgoing-commits';
import { getBranchChangeReason, RepositoryBranchMenu } from '@/components/settings/repository-branch-menu';
import { SyncedRepos } from '@/components/settings/synced-repos';
import { TestStatusButton } from '@/components/settings/test-status-button';
import { Button } from '@/components/ui/button';
import { ConfirmationDialog } from '@/components/ui/confirmation-dialog';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { ErrorMessage } from '@/components/ui/error-message';
import { Input } from '@/components/ui/input';
import { Spinner } from '@/components/ui/spinner';
import { useContextChanges } from '@/hooks/use-context-changes';
import { useLatestChangesRun } from '@/hooks/use-latest-changes-run';
import { invalidateExplorerQueries } from '@/lib/context-explorer-queries';
import { getReviewRequestNumber } from '@/lib/review-request';
import { cn } from '@/lib/utils';
import { trpc } from '@/main';

interface ContextGitPanelProps {
	selectedDiffPath: string | null;
	selectedUpstreamDiffPath: string | null;
	hasUnsavedFileChanges: boolean;
	onViewDiff: (path: string) => void;
	/** Without it, as in the Context Hub, the repositories `nao sync` copies are not shown. */
	onViewUpstreamDiff?: (path: string) => void;
	onCommitted: (paths: string[]) => Promise<void>;
	onDiscarded: (path: string) => Promise<void>;
	onDiscardAll: () => Promise<void>;
	onRepositoryChanged: () => void;
	/** Without it, as in the Context Hub, the panel offers no tests. */
	onOpenTests?: () => void;
}

type ReviewRequestState = { kind: 'created'; url: string } | { kind: 'link'; url: string; apiRefused?: boolean };

interface ReviewRequestLinkInfo {
	url: string;
	label: string;
	title: string;
}

const FALLBACK_BASE_NOTICE = 'This branch started from the current version and may need updating before review.';

/**
 * The Changes view of the File Explorer: the user's changes to the context, as a git branch to commit, push and get
 * reviewed or as a draft saved in nao, then the repositories `nao sync` copies into the context.
 */
export function ContextGitPanel({
	selectedDiffPath,
	selectedUpstreamDiffPath,
	hasUnsavedFileChanges,
	onViewDiff,
	onViewUpstreamDiff,
	onCommitted,
	onDiscarded,
	onDiscardAll,
	onRepositoryChanged,
	onOpenTests,
}: ContextGitPanelProps) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const queryClient = useQueryClient();
	const navigate = useNavigate();
	const [selectedPaths, setSelectedPaths] = useState<Set<string>>(() => new Set());
	const [discardFile, setDiscardFile] = useState<ContextChangedFile | null>(null);
	const [isDiscardAllOpen, setIsDiscardAllOpen] = useState(false);
	const [isCreateBranchOpen, setIsCreateBranchOpen] = useState(false);
	const [isUpdateWorktreeOpen, setIsUpdateWorktreeOpen] = useState(false);
	const [isUpdateWorktreeBlocked, setIsUpdateWorktreeBlocked] = useState(false);
	const [newBranchName, setNewBranchName] = useState('');
	const [commitMessage, setCommitMessage] = useState('');
	const [fallbackBaseNotice, setFallbackBaseNotice] = useState(false);
	const [pushedReviewRequest, setPushedReviewRequest] = useState<ReviewRequestState | null>(null);
	const knownChangedPathsRef = useRef<Set<string>>(new Set());

	const { repositoryStatus, changedFiles, isGitAvailable, isNaoDraft } = useContextChanges();
	const status = repositoryStatus.data;
	const branches = status?.branches ?? null;
	const currentBranch = branches?.currentBranch ?? null;
	const defaultBranch = branches?.defaultBranch ?? null;
	const suggestedBranchName = useQuery({
		...trpc.contextExplorer.suggestBranchName.queryOptions(),
		enabled: isGitAvailable && currentBranch === defaultBranch,
	});
	const projectSync = useQuery({
		...trpc.projectSync.getStatus.queryOptions(),
		enabled: isGitAvailable,
	});
	const syncStatus = projectSync.data?.run?.status;
	const isProjectSyncing = syncStatus === 'queued' || syncStatus === 'running';
	const syncPausedReason = isProjectSyncing ? 'Git actions are paused until the project sync finishes.' : null;
	const latestRun = useLatestChangesRun(getOwnChangesSource({ isNaoDraft, isGitAvailable, currentBranch }));
	const changedFileList = changedFiles.data ?? [];
	const hasUncommittedChanges = changedFileList.length > 0;
	const hasKnownDirtyWorktree = hasUnsavedFileChanges || hasUncommittedChanges;
	const commitBranchName = suggestedBranchName.data?.trim() || branches?.suggestedBranch.trim() || null;

	useEffect(() => {
		if (!changedFiles.data) {
			return;
		}
		const changedPaths = new Set(changedFiles.data.map((file) => file.path));
		const knownPaths = knownChangedPathsRef.current;
		knownChangedPathsRef.current = changedPaths;
		setSelectedPaths((selected) => {
			const next = new Set([...selected].filter((path) => changedPaths.has(path)));
			for (const path of changedPaths) {
				if (!knownPaths.has(path)) {
					next.add(path);
				}
			}
			return areSetsEqual(selected, next) ? selected : next;
		});
	}, [changedFiles.data]);

	useEffect(() => {
		setPushedReviewRequest(null);
	}, [currentBranch]);

	const refreshExplorer = async (resetViewer: boolean) => {
		await invalidateExplorerQueries(queryClient);
		if (resetViewer) {
			onRepositoryChanged();
		}
	};

	const switchBranch = useMutation(
		trpc.contextExplorer.switchBranch.mutationOptions({
			onSuccess: async () => {
				await refreshExplorer(true);
			},
		}),
	);

	const pullBranch = useMutation(
		trpc.contextExplorer.pullBranch.mutationOptions({
			onSuccess: async () => {
				await refreshExplorer(true);
			},
		}),
	);

	const updateWorktree = useMutation(
		trpc.contextExplorer.updateWorktree.mutationOptions({
			onSuccess: () => {
				setIsUpdateWorktreeOpen(false);
				setIsUpdateWorktreeBlocked(false);
				onRepositoryChanged();
				void invalidateExplorerQueries(queryClient);
			},
			onError: (error) => {
				if (isDirtyWorktreeConflict(error)) {
					setIsUpdateWorktreeBlocked(true);
				}
			},
		}),
	);

	const createBranch = useMutation(
		trpc.contextExplorer.createBranch.mutationOptions({
			onSuccess: async (result) => {
				setIsCreateBranchOpen(false);
				setNewBranchName('');
				setFallbackBaseNotice(result.usedFallbackBase);
				await refreshExplorer(true);
			},
		}),
	);

	const commitChanges = useMutation(
		trpc.contextExplorer.commitChanges.mutationOptions({
			onSuccess: async (_result, variables) => {
				await handleCommitSuccess(toCommittedPaths(variables.paths), currentBranch, false);
				await refreshExplorer(false);
			},
		}),
	);

	const createBranchAndCommit = useMutation(
		trpc.contextExplorer.createBranchAndCommit.mutationOptions({
			onSuccess: async (result, variables) => {
				await handleCommitSuccess(toCommittedPaths(variables.paths), result.branch, result.usedFallbackBase);
				await refreshExplorer(false);
			},
		}),
	);

	const generateCommitMessage = useMutation(
		trpc.contextExplorer.generateCommitMessage.mutationOptions({
			onSuccess: (message) => setCommitMessage(message),
		}),
	);

	const pushBranch = useMutation(
		trpc.contextExplorer.pushBranch.mutationOptions({
			onSuccess: async (result) => {
				setPushedReviewRequest(result.reviewRequest);
				await refreshExplorer(false);
			},
		}),
	);

	const undoLastCommit = useMutation(
		trpc.contextExplorer.undoLastCommit.mutationOptions({
			onSuccess: async () => {
				await refreshExplorer(false);
			},
		}),
	);

	const discardChange = useMutation(
		trpc.contextExplorer.discardLocalChange.mutationOptions({
			onSuccess: async (_result, variables) => {
				await Promise.all([invalidateExplorerQueries(queryClient), onDiscarded(variables.path)]);
				setDiscardFile(null);
			},
		}),
	);

	const discardAllChanges = useMutation(
		trpc.contextExplorer.discardAllChanges.mutationOptions({
			onSuccess: async () => {
				await Promise.all([invalidateExplorerQueries(queryClient), onDiscardAll()]);
				setIsDiscardAllOpen(false);
			},
		}),
	);

	const handleCommitSuccess = async (paths: string[], branch: string | null, usedFallbackBase: boolean) => {
		await onCommitted(paths);
		if (!branch) {
			return;
		}
		setCommitMessage('');
		setSelectedPaths(new Set());
		setFallbackBaseNotice(usedFallbackBase);
	};

	const selectedChangedPaths = changedFileList
		.filter((file) => selectedPaths.has(file.path))
		.map((file) => file.path);

	const toCommittedPaths = (paths: string[] | 'all') => {
		return paths === 'all' ? changedFileList.map((file) => file.path) : paths;
	};

	const handleCommit = async ({ push }: { push: boolean }) => {
		const message = commitMessage.trim();
		if (!message || selectedChangedPaths.length === 0 || !currentBranch || !defaultBranch) {
			return;
		}
		const paths = selectedChangedPaths.length === changedFileList.length ? 'all' : selectedChangedPaths;
		setFallbackBaseNotice(false);
		commitChanges.reset();
		createBranchAndCommit.reset();
		try {
			if (currentBranch === defaultBranch) {
				await createBranchAndCommit.mutateAsync({
					branch: commitBranchName || undefined,
					paths,
					message,
				});
			} else {
				await commitChanges.mutateAsync({ paths, message });
			}
		} catch {
			return;
		}
		if (push) {
			handlePush();
		}
	};

	const handlePush = () => {
		setPushedReviewRequest(null);
		pushBranch.reset();
		pushBranch.mutate();
	};

	const togglePath = (path: string) => {
		setSelectedPaths((current) => {
			const next = new Set(current);
			if (next.has(path)) {
				next.delete(path);
			} else {
				next.add(path);
			}
			return next;
		});
	};

	const openUpdateDialog = () => {
		updateWorktree.reset();
		setIsUpdateWorktreeBlocked(hasKnownDirtyWorktree);
		setIsUpdateWorktreeOpen(true);
	};

	const openDiscard = (file: ContextChangedFile) => {
		discardChange.reset();
		setDiscardFile(file);
	};

	const openDiscardAll = () => {
		discardAllChanges.reset();
		setIsDiscardAllOpen(true);
	};

	const commitPending = commitChanges.isPending || createBranchAndCommit.isPending;
	const commitError =
		commitChanges.error?.message ?? createBranchAndCommit.error?.message ?? generateCommitMessage.error?.message;
	const branchChangeDisabled =
		isProjectSyncing ||
		changedFiles.isLoading ||
		changedFiles.isError ||
		hasUncommittedChanges ||
		hasUnsavedFileChanges ||
		switchBranch.isPending ||
		pullBranch.isPending ||
		createBranch.isPending ||
		commitPending;
	const branchChangeReason =
		syncPausedReason ??
		getBranchChangeReason({
			hasUnsavedFileChanges,
			isLoading: changedFiles.isLoading,
			isError: changedFiles.isError,
			hasUncommittedChanges,
		});
	const canCommit =
		!isProjectSyncing &&
		selectedChangedPaths.length > 0 &&
		commitMessage.trim().length > 0 &&
		currentBranch !== null &&
		defaultBranch !== null;
	const openReviewRequest = status?.openReviewRequest ?? null;
	const aheadCommitCount = branches?.aheadCommitCount ?? 0;
	const unpushedCommitCount = branches?.unpushedCommitCount ?? 0;
	const isReviewBranch =
		currentBranch !== null &&
		defaultBranch !== null &&
		currentBranch !== defaultBranch &&
		branches?.isCurrentBranchOwned !== false;
	const canPush = isReviewBranch && (unpushedCommitCount > 0 || (aheadCommitCount > 0 && openReviewRequest === null));
	const hasDraftChanges = hasUncommittedChanges || (isReviewBranch && aheadCommitCount > 0);
	const reviewRequest = pushedReviewRequest ?? openReviewRequest;
	const reviewAbbreviation = status?.repo?.platform === 'gitlab' ? 'MR' : 'PR';
	const reviewName = t(status?.repo?.platform === 'gitlab' ? 'merge request' : 'pull request');
	const discardDisabledReason =
		syncPausedReason ??
		(hasUnsavedFileChanges ? t('Save or discard the open file before discarding saved changes.') : null);
	const apiRefusedNotice =
		reviewRequest?.kind === 'link' && reviewRequest.apiRefused
			? formatLocaleText(
					t,
					'Branch pushed. The git provider could not create the {0} automatically, so open it yourself.',
					[reviewName],
				)
			: null;
	const notice =
		[apiRefusedNotice, fallbackBaseNotice ? t(FALLBACK_BASE_NOTICE) : null].filter(Boolean).join(' ') || null;
	const reviewRequestLink = toReviewRequestLinkInfo(reviewRequest, reviewAbbreviation, reviewName, t);

	return (
		<div className='flex h-full min-h-0 flex-col overflow-y-auto pb-2'>
			<section aria-label={isNaoDraft ? t("Your draft") : t("Your changes")} className='flex flex-col'>
				{repositoryStatus.isLoading ? (
					<div className='flex justify-center py-6'>
						<Spinner />
					</div>
				) : repositoryStatus.isError ? (
					<div className='flex flex-col items-start gap-2 p-3'>
						<ErrorMessage message={repositoryStatus.error.message || t("Failed to load repository status")} />
						<Button variant='outline' size='pill' onClick={() => repositoryStatus.refetch()}><LocalizedText text={"Retry"} /></Button>
					</div>
				) : isNaoDraft ? (
					<NaoDraftChanges
						files={changedFileList}
						latestRun={latestRun}
						selectedDiffPath={selectedDiffPath}
						discardDisabledReason={discardDisabledReason}
						isLoading={changedFiles.isLoading}
						error={changedFiles.error?.message}
						onRetry={() => changedFiles.refetch()}
						onViewDiff={onViewDiff}
						onDiscard={openDiscard}
						onDiscardAll={openDiscardAll}
						onTest={onOpenTests}
						onSetup={() => navigate({ to: '/settings/git' })}
					/>
				) : !isGitAvailable || !branches ? (
					<UnavailableGit
						message={status?.gitUnavailableMessage ?? t("Git actions are unavailable for this project.")}
						onSetup={() => navigate({ to: '/settings/git' })}
					/>
				) : (
					<>
						<PanelBar>
							<RepositoryBranchMenu
								currentBranch={currentBranch}
								defaultBranch={branches.defaultBranch}
								isCurrentBranchOwned={branches.isCurrentBranchOwned}
								disabledReason={
									branchChangeDisabled
										? (branchChangeReason ?? 'Wait for the current change to finish.')
										: null
								}
								switchingBranch={switchBranch.isPending ? switchBranch.variables.branch : null}
								onSwitch={(branch) => switchBranch.mutate({ branch })}
								onCreate={() => {
									createBranch.reset();
									setIsCreateBranchOpen(true);
								}}
							/>
							{hasDraftChanges && onOpenTests && (
								<TestStatusButton label={t("Test your changes")} result={latestRun} onClick={onOpenTests} />
							)}
							{reviewRequestLink && <ReviewRequestLink link={reviewRequestLink} />}
							{status?.fileExplorerUpdate?.updateNeeded === true ? (
								<UpdateButton
									branch={status.fileExplorerUpdate.branch}
									disabledReason={syncPausedReason}
									onUpdate={openUpdateDialog}
								/>
							) : (
								<PullButton
									branch={currentBranch}
									isPulling={pullBranch.isPending}
									disabledReason={
										branchChangeDisabled && !pullBranch.isPending
											? (branchChangeReason ?? 'Wait for the current change to finish.')
											: null
									}
									onPull={() => pullBranch.mutate()}
								/>
							)}
						</PanelBar>
						<div className='flex flex-col gap-1.5 empty:hidden'>
							{!branches.isCurrentBranchOwned ? (
								<ReadOnlyBranchNote />
							) : hasUncommittedChanges ? (
								<CommitComposer
									message={commitMessage}
									selectedCount={selectedChangedPaths.length}
									changedCount={changedFileList.length}
									newBranchName={currentBranch === defaultBranch ? commitBranchName : null}
									canCommit={canCommit}
									isDisabled={isProjectSyncing}
									isCommitting={commitPending || pushBranch.isPending}
									isWritingMessage={generateCommitMessage.isPending}
									onMessageChange={setCommitMessage}
									onWriteMessage={() => generateCommitMessage.mutate({ paths: selectedChangedPaths })}
									onEditBranchName={() => {
										createBranch.reset();
										setNewBranchName(commitBranchName ?? '');
										setIsCreateBranchOpen(true);
									}}
									onCommit={(options) => void handleCommit(options)}
								/>
							) : (
								canPush && (
									<Button
										variant='secondary'
										size='sm'
										className='mx-2 h-7 text-xs'
										aria-label={t("Push commits")}
										disabled={isProjectSyncing || pushBranch.isPending || undoLastCommit.isPending}
										isLoading={pushBranch.isPending}
										onClick={handlePush}
									>
										{getPushLabel(
											unpushedCommitCount,
											openReviewRequest !== null,
											reviewAbbreviation,
										)}
									</Button>
								)
							)}
							<PanelMessages
								errors={[
									switchBranch.error?.message,
									pullBranch.error?.message,
									commitError,
									pushBranch.error?.message,
									undoLastCommit.error?.message,
								]}
								notice={notice}
							/>
						</div>
						<ChangesSection
							title={t("Changes")}
							count={changedFileList.length}
							actions={
								hasUncommittedChanges && (
									<DiscardAllButton disabledReason={discardDisabledReason} onClick={openDiscardAll} />
								)
							}
						>
							<ChangedFileList
								files={changedFileList}
								selection={{ selectedPaths, onToggle: togglePath }}
								selectedDiffPath={selectedDiffPath}
								discardDisabledReason={discardDisabledReason}
								isLoading={changedFiles.isLoading}
								error={changedFiles.error?.message}
								emptyMessage={t("Nothing to commit")}
								onRetry={() => changedFiles.refetch()}
								onViewDiff={onViewDiff}
								onDiscard={openDiscard}
							/>
						</ChangesSection>
						<OutgoingCommits
							commits={branches.unpushedCommits}
							isUndoing={undoLastCommit.isPending}
							disabled={isProjectSyncing || pushBranch.isPending || undoLastCommit.isPending}
							onUndo={() => undoLastCommit.mutate()}
						/>
					</>
				)}
			</section>

			{onViewUpstreamDiff && onOpenTests && (
				<SyncedRepos
					selectedPath={selectedUpstreamDiffPath}
					hasUnsavedFileChanges={hasUnsavedFileChanges}
					onViewDiff={onViewUpstreamDiff}
					onOpenTests={onOpenTests}
				/>
			)}

			<CreateBranchDialog
				open={isCreateBranchOpen}
				branchName={newBranchName}
				isPending={createBranch.isPending}
				error={createBranch.error?.message}
				onBranchNameChange={setNewBranchName}
				onOpenChange={setIsCreateBranchOpen}
				onCreate={() => createBranch.mutate({ branch: newBranchName.trim() })}
			/>
			<ContextWorktreeUpdateDialog
				open={isUpdateWorktreeOpen}
				branch={status?.fileExplorerUpdate?.branch ?? defaultBranch ?? 'the live branch'}
				isPending={updateWorktree.isPending}
				isBlocked={isUpdateWorktreeBlocked || (isUpdateWorktreeOpen && hasKnownDirtyWorktree)}
				error={updateWorktree.error?.message}
				onOpenChange={(open) => {
					if (!open && !updateWorktree.isPending) {
						setIsUpdateWorktreeOpen(false);
						setIsUpdateWorktreeBlocked(false);
						updateWorktree.reset();
					}
				}}
				onConfirm={() => {
					if (hasKnownDirtyWorktree) {
						setIsUpdateWorktreeBlocked(true);
						return;
					}
					updateWorktree.mutate({ requiredCommits: [] });
				}}
			/>
			<ConfirmationDialog
				open={discardFile !== null}
				title={getSingleDiscardTitle(discardFile, t)}
				description={formatLocaleText(translateSettingsText, "Are you sure you want to discard the {0} changes to this file?", [isNaoDraft ? translateSettingsText("draft") : translateSettingsText("uncommitted")])}
				confirmLabel={translateSettingsText("Discard")}
				isPending={discardChange.isPending}
				error={discardChange.error?.message}
				preventCloseWhilePending
				onOpenChange={(open) => {
					if (!open && !discardChange.isPending) {
						setDiscardFile(null);
					}
				}}
				onConfirm={() => {
					if (discardFile) {
						discardChange.mutate({ path: discardFile.path });
					}
				}}
			/>
			<ConfirmationDialog
				open={isDiscardAllOpen}
				title={t("Discard all changes?")}
				description={getDiscardAllDescription(changedFileList.length, isNaoDraft, t)}
				confirmLabel={translateSettingsText("Discard all")}
				isPending={discardAllChanges.isPending}
				error={discardAllChanges.error?.message}
				preventCloseWhilePending
				onOpenChange={(open) => {
					if (!open && !discardAllChanges.isPending) {
						setIsDiscardAllOpen(false);
					}
				}}
				onConfirm={() => discardAllChanges.mutate()}
			/>
		</div>
	);
}

function PanelBar({ children }: { children: ReactNode }) {
	return <div className='flex h-9 shrink-0 items-center gap-1 pr-2 pl-1.5'>{children}</div>;
}

function PanelMessages({ errors, notice }: { errors: (string | undefined)[]; notice: string | null }) {
	const error = errors.find(Boolean);
	if (!error && !notice) {
		return null;
	}
	return (
		<div className='flex flex-col gap-1 px-2'>
			{error && <ErrorMessage message={error} />}
			{notice && <p className='text-[11px] text-amber-700 dark:text-amber-400'>{notice}</p>}
		</div>
	);
}

/** The live branch moved on since the File Explorer was set up, which the user brings in when ready. */
function UpdateButton({
	branch,
	disabledReason,
	onUpdate,
}: {
	branch: string;
	disabledReason: string | null;
	onUpdate: () => void;
}) {
	const { t: translateSettingsTemplate } = useLocale();
	const { t } = useLocale();
	return (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			className='relative'
			aria-label={t("Update File Explorer")}
			title={disabledReason ?? formatLocaleText(translateSettingsTemplate, "{0} has new changes. Update File Explorer", [branch])}
			disabled={disabledReason !== null}
			onClick={onUpdate}
		>
			<RefreshCw />
			<span aria-hidden='true' className='absolute top-1 right-1 size-1.5 rounded-full bg-primary' />
		</Button>
	);
}

/** Fetches the latest commit of the branch shown: the live context on the default branch, else its pushed head. */
function PullButton({
	branch,
	isPulling,
	disabledReason,
	onPull,
}: {
	branch: string | null;
	isPulling: boolean;
	disabledReason: string | null;
	onPull: () => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	return (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			aria-label={t("Pull the latest commit")}
			title={disabledReason ?? formatLocaleText(translateSettingsText, "Pull the latest commit of {0}", [branch ?? translateSettingsText("this branch")])}
			disabled={isPulling || disabledReason !== null}
			onClick={onPull}
		>
			<RefreshCw className={cn(isPulling && 'animate-spin')} />
		</Button>
	);
}

function ReviewRequestLink({ link }: { link: ReviewRequestLinkInfo }) {
	return (
		<a
			href={link.url}
			target='_blank'
			rel='noopener noreferrer'
			aria-label={link.title}
			title={link.title}
			className='flex h-6 shrink-0 items-center gap-1 rounded-md px-1.5 text-[11px] transition-colors hover:bg-muted'
		>
			<GitPullRequest className='size-3 text-emerald-600 dark:text-emerald-400' />
			{link.label}
		</a>
	);
}

function DiscardAllButton({ disabledReason, onClick }: { disabledReason: string | null; onClick: () => void }) {
	const { t } = useLocale();
	return (
		<Button
			variant='ghost-muted'
			size='icon-xs'
			className='size-5 enabled:hover:text-destructive'
			aria-label={t("Discard all changes")}
			title={disabledReason ?? t("Discard all changes")}
			disabled={disabledReason !== null}
			onClick={onClick}
		>
			<Undo2 className='size-3' />
		</Button>
	);
}

/** A branch of another user, shown as it is pushed: changes go to a branch of one's own. */
function ReadOnlyBranchNote() {
	return (
		<p className='px-3 pb-1 text-[11px] text-muted-foreground'><LocalizedText text={"This branch belongs to another user, so it is read-only here. Switch to one of your branches, or create one, to make changes."} /></p>
	);
}

function NaoDraftChanges({
	files,
	latestRun,
	selectedDiffPath,
	discardDisabledReason,
	isLoading,
	error,
	onRetry,
	onViewDiff,
	onDiscard,
	onDiscardAll,
	onTest,
	onSetup,
}: {
	files: ContextChangedFile[];
	latestRun: ChangesRunResult | null;
	selectedDiffPath: string | null;
	discardDisabledReason: string | null;
	isLoading: boolean;
	error: string | undefined;
	onRetry: () => void;
	onViewDiff: (path: string) => void;
	onDiscard: (file: ContextChangedFile) => void;
	onDiscardAll: () => void;
	onTest?: () => void;
	onSetup: () => void;
}) {
	const { t } = useLocale();
	return (
		<>
			<PanelBar>
				<span className='flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 text-xs'>
					<PenLine className='size-3 shrink-0 text-muted-foreground' /><LocalizedText text={"Draft"} /><span className='truncate text-muted-foreground'><LocalizedText text={"· only you"} /></span>
				</span>
				{latestRun && onTest && <TestStatusButton label={t("Open tests")} result={latestRun} onClick={onTest} />}
			</PanelBar>
			{files.length > 0 && onTest && (
				<Button variant='secondary' size='sm' className='mx-2 h-7 text-xs' onClick={onTest}>
					<FlaskConical /><LocalizedText text={"Test vs production"} /></Button>
			)}
			<ChangesSection
				title={t("Changes")}
				count={files.length}
				actions={
					files.length > 0 && (
						<DiscardAllButton disabledReason={discardDisabledReason} onClick={onDiscardAll} />
					)
				}
			>
				<ChangedFileList
					files={files}
					selectedDiffPath={selectedDiffPath}
					discardDisabledReason={discardDisabledReason}
					isLoading={isLoading}
					error={error}
					emptyMessage={t("No draft changes")}
					onRetry={onRetry}
					onViewDiff={onViewDiff}
					onDiscard={onDiscard}
				/>
			</ChangesSection>
			<p className='px-3 pt-1 pb-2 text-[11px] text-muted-foreground'><LocalizedText text={"Saved in nao."} />{' '}
				<button type='button' className='cursor-pointer text-foreground hover:underline' onClick={onSetup}><LocalizedText text={"Connect a repository"} /></button>{' '}<LocalizedText text={"to commit it."} /></p>
		</>
	);
}

function UnavailableGit({ message, onSetup }: { message: string; onSetup: () => void }) {
	return (
		<p className='px-3 py-2.5 text-[11px] text-muted-foreground'>
			{message}{' '}
			<button type='button' className='cursor-pointer text-foreground hover:underline' onClick={onSetup}><LocalizedText text={"Set up git"} /></button>
		</p>
	);
}

function CreateBranchDialog({
	open,
	branchName,
	isPending,
	error,
	onBranchNameChange,
	onOpenChange,
	onCreate,
}: {
	open: boolean;
	branchName: string;
	isPending: boolean;
	error: string | undefined;
	onBranchNameChange: (value: string) => void;
	onOpenChange: (open: boolean) => void;
	onCreate: () => void;
}) {
	const { t } = useLocale();
	return (
		<Dialog open={open} onOpenChange={(nextOpen) => !isPending && onOpenChange(nextOpen)}>
			<DialogContent>
				<DialogHeader>
					<DialogTitle><LocalizedText text={"Create a branch"} /></DialogTitle>
					<DialogDescription><LocalizedText text={"The new branch starts from the repository's default branch."} /></DialogDescription>
				</DialogHeader>
				<form
					className='flex flex-col gap-4'
					onSubmit={(event) => {
						event.preventDefault();
						event.stopPropagation();
						if (!branchName.trim() || isPending) {
							return;
						}
						onCreate();
					}}
				>
					<div className='flex flex-col gap-2'>
						<label htmlFor='branch-name' className='text-sm font-medium'><LocalizedText text={"Branch name"} /></label>
						<Input
							id='branch-name'
							type='text'
							value={branchName}
							onChange={(event) => onBranchNameChange(event.target.value)}
							placeholder={t("nao/context-edits")}
							autoFocus
						/>
					</div>
					{error && <p className='text-red-500 text-center text-sm'>{error}</p>}
					<div className='flex justify-end gap-2'>
						<Button
							type='button'
							variant='outline'
							className='rounded-full border'
							disabled={isPending}
							onClick={() => onOpenChange(false)}
						><LocalizedText text={"Cancel"} /></Button>
						<Button
							type='submit'
							variant='primary-gradient'
							className='rounded-full'
							disabled={!branchName.trim() || isPending}
							isLoading={isPending}
						><LocalizedText text={"Create branch"} /></Button>
					</div>
				</form>
			</DialogContent>
		</Dialog>
	);
}

function getOwnChangesSource({
	isNaoDraft,
	isGitAvailable,
	currentBranch,
}: {
	isNaoDraft: boolean;
	isGitAvailable: boolean;
	currentBranch: string | null;
}): ChangesRunSource | null {
	if (isNaoDraft) {
		return { kind: 'own', branch: null };
	}
	return isGitAvailable && currentBranch ? { kind: 'own', branch: currentBranch } : null;
}

function getPushLabel(unpushedCommitCount: number, hasReviewRequest: boolean, reviewAbbreviation: string): string {
	if (!hasReviewRequest) {
		return `Push & open ${reviewAbbreviation}`;
	}
	return `Push ${unpushedCommitCount} ${unpushedCommitCount === 1 ? 'commit' : 'commits'}`;
}

function toReviewRequestLinkInfo(
	reviewRequest: ReviewRequestState | null,
	abbreviation: string,
	name: string,
	t: (text: string) => string,
): ReviewRequestLinkInfo | null {
	if (!reviewRequest) {
		return null;
	}
	const number = getReviewRequestNumber(reviewRequest.url);
	if (reviewRequest.kind === 'link') {
		const label = formatLocaleText(t, 'Open {0}', [abbreviation]);
		return { url: reviewRequest.url, label, title: label };
	}
	return {
		url: reviewRequest.url,
		label: number ? `#${number}` : abbreviation,
		title: number ? formatLocaleText(t, 'View {0} #{1}', [name, number]) : formatLocaleText(t, 'View {0}', [name]),
	};
}

function getSingleDiscardTitle(file: ContextChangedFile | null, t: (text: string) => string): string {
	if (!file) {
		return t('Discard changes?');
	}
	const fileName = file.path.split('/').pop() ?? file.path;
	return formatLocaleText(t, 'Discard {0}?', [fileName]);
}

function getDiscardAllDescription(changeCount: number, isNaoDraft: boolean, t: (text: string) => string): string {
	const fileCount = formatLocaleText(t, changeCount === 1 ? '1 file' : '{0} files', [changeCount]);
	const changeType = t(isNaoDraft ? 'draft' : 'uncommitted');
	return formatLocaleText(t, 'Are you sure you want to discard the {0} changes across {1}?', [changeType, fileCount]);
}

function areSetsEqual(left: Set<string>, right: Set<string>): boolean {
	return left.size === right.size && [...left].every((value) => right.has(value));
}
