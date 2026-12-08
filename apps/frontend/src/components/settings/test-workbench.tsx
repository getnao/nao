import { LocalizedText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { fromExplorerTestPath } from '@nao/shared/test-paths';
import { CircleAlert, Play } from 'lucide-react';
import { useState } from 'react';
import type { ReactNode } from 'react';

import type { RunFilters } from '@/components/settings/test-run-filter-menu';
import type { RunBranches } from '@/components/settings/test-run-labels';
import type { RunListContext } from '@/components/settings/test-run-list-item';
import type { DraftContext, RunQueue, TestHistoryRun } from '@/components/settings/test-run-types';
import type { TestFileValidationState } from '@/hooks/use-test-file-validation';
import type { ContextRunMode } from '@/hooks/use-test-run-start';
import type { TestRunSettings } from '@/hooks/use-test-run-settings';
import { RecentRunsHeader, RunsColumn } from '@/components/settings/test-drawer-layout';
import { RunDetails } from '@/components/settings/test-run-details';
import { ALL_RUNS, matchesRunFilters } from '@/components/settings/test-run-filter-menu';
import { BranchCode, BranchName, getMainBranch, getRunBranches } from '@/components/settings/test-run-labels';
import { describeRunListItem, RunListItem } from '@/components/settings/test-run-list-item';
import { listQueuedRuns } from '@/components/settings/test-run-types';
import { Button } from '@/components/ui/button';
import { Empty } from '@/components/ui/empty';
import { Spinner } from '@/components/ui/spinner';
import { useTestHistory } from '@/hooks/use-test-history';
import { useTestFileRun } from '@/hooks/use-test-run-start';

interface TestWorkbenchProps {
	testFile: { path: string; content: string };
	validation: TestFileValidationState;
	draft: DraftContext | null;
	/** The run shown, or `null` for the latest one. */
	selectedRunId: string | null;
	onSelectRun: (runId: string) => void;
	/** Opens a run of several tests in the "All tests" tab, with all its tests. */
	onOpenSuiteRun: (runId: string) => void;
	runSettings: TestRunSettings;
	runQueue: RunQueue;
	onRunStarted: (run: { id: string }) => void;
}

export function TestWorkbench({
	testFile,
	validation,
	draft,
	selectedRunId,
	onSelectRun,
	onOpenSuiteRun,
	runSettings,
	runQueue,
	onRunStarted,
}: TestWorkbenchProps) {
	const history = useTestHistory(testFile.path, selectedRunId);
	const currentHash = validation.validation?.test?.hash;
	const runs = history.data ?? [];
	const selectedRun = runs.find((run) => run.id === selectedRunId) ?? runs.at(0);
	const runListContext = {
		mainBranch: getMainBranch(draft),
		testPath: fromExplorerTestPath(testFile.path),
		queuedRunIds: listQueuedRuns(runQueue.runs).map((run) => run.id),
	};

	return (
		<div className='flex h-full min-h-0 flex-col'>
			<ValidationNotice validation={validation} />

			{history.isLoading ? (
				<div className='flex flex-1 items-center justify-center'>
					<Spinner />
				</div>
			) : history.error ? (
				<Empty className='flex-1'><LocalizedText text={"Could not load the runs of this test: "} />{history.error.message}</Empty>
			) : runs.length === 0 || !selectedRun ? (
				<NeverRunState
					testFile={testFile}
					validation={validation}
					draft={draft}
					runSettings={runSettings}
					runQueue={runQueue}
					onRunStarted={onRunStarted}
				/>
			) : (
				<div className='flex min-h-0 flex-1'>
					<RunList
						runs={runs}
						selectedRunId={selectedRun.id}
						currentHash={currentHash}
						runListContext={runListContext}
						onSelect={onSelectRun}
					/>
					<RunDetails
						key={selectedRun.id}
						run={selectedRun}
						isOutdated={isRunOfAnotherVersion(selectedRun, currentHash)}
						branches={getRunBranches(selectedRun, draft)}
						onOpenSuiteRun={onOpenSuiteRun}
					/>
				</div>
			)}
		</div>
	);
}

function RunList({
	runs,
	selectedRunId,
	currentHash,
	runListContext,
	onSelect,
}: {
	runs: TestHistoryRun[];
	selectedRunId: string;
	currentHash: string | undefined;
	runListContext: RunListContext;
	onSelect: (runId: string) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const [filters, setFilters] = useState<RunFilters>(ALL_RUNS);
	const listedRuns = runs.filter((run) => matchesRunFilters(run, filters));
	return (
		<RunsColumn>
			<RecentRunsHeader filters={filters} onChange={setFilters} />
			{listedRuns.length === 0 && (
				<span className='px-3 py-2 text-muted-foreground'><LocalizedText text={"No run matches the filter."} /></span>
			)}
			<div className='flex flex-col gap-0.5 p-1' role='listbox' aria-label={translateSettingsText("Runs")}>
				{listedRuns.map((run) => (
					<RunListItem
						key={run.id}
						view={describeRunListItem(run, runListContext)}
						isSelected={run.id === selectedRunId}
						isOutdated={isRunOfAnotherVersion(run, currentHash)}
						isOption
						onSelect={() => onSelect(run.id)}
					/>
				))}
			</div>
		</RunsColumn>
	);
}

/** Says the test has not run yet, with a button that runs it the way the tab's play button would. */
function NeverRunState({
	testFile,
	validation,
	draft,
	runSettings,
	runQueue,
	onRunStarted,
}: {
	testFile: { path: string; content: string };
	validation: TestFileValidationState;
	draft: DraftContext | null;
	runSettings: TestRunSettings;
	runQueue: RunQueue;
	onRunStarted: (run: { id: string }) => void;
}) {
	const testRun = useTestFileRun({
		testPath: testFile.path,
		testFile,
		isTestFileInvalid: !validation.validation?.test,
		settings: runSettings,
		draft,
		runQueue,
		onRunStarted,
	});
	const branches = getRunBranches({}, draft);
	const invitation = describeRunInvitation(testRun.mode, branches);

	return (
		<div className='flex flex-1 flex-col items-center justify-center gap-1 p-4 text-center text-sm'>
			<span className='font-medium text-foreground'><LocalizedText text={"This test has not run yet."} /></span>
			<span className='text-muted-foreground'>{invitation.sentence}</span>
			<Button
				type='button'
				size='sm'
				className='mt-3 gap-1.5'
				disabled={testRun.disabledReason !== null}
				title={testRun.disabledReason ?? undefined}
				onClick={testRun.run}
			>
				{testRun.isStarting ? <Spinner className='size-3.5' /> : <Play className='size-3.5' />}
				<span>{invitation.button}</span>
			</Button>
			{testRun.error && <span className='text-xs text-destructive'>{testRun.error}</span>}
		</div>
	);
}

/** Says why the test cannot run, and nothing while it is valid, as the tab already names it. */
function ValidationNotice({ validation }: { validation: TestFileValidationState }) {
	const message = describeValidationError(validation);
	if (!message) {
		return null;
	}
	return (
		<div className='flex shrink-0 items-start gap-1.5 border-b bg-destructive/5 px-3 py-1.5 text-xs text-destructive'>
			<CircleAlert className='mt-px size-3.5 shrink-0' />
			<pre className='min-w-0 font-sans whitespace-pre-wrap'>{message}</pre>
		</div>
	);
}

function describeRunInvitation(
	mode: ContextRunMode,
	branches: RunBranches,
): { sentence: ReactNode; button: ReactNode } {
	switch (mode) {
		case 'compare':
			return {
				sentence: (
					<>
						<LocalizedText text={"Compare it with "} /><BranchName name={branches.main} /> <LocalizedText text={"to see how your changes affect it. "} /></>
				),
				button: (
					<>
						<LocalizedText text={"Compare with "} /><BranchCode name={branches.main} />
					</>
				),
			};
		case 'changes':
			return {
				sentence: 'Run it with your changes to check that the agent answers like the reference SQL.',
				button: 'Run with your changes',
			};
		case 'production':
			return {
				sentence: 'Run it to check that the agent answers like the reference SQL.',
				button: 'Run test',
			};
	}
}

function describeValidationError(validation: TestFileValidationState): string | null {
	if (validation.error) {
		return `Could not check the test: ${validation.error}`;
	}
	const checked = validation.validation;
	if (checked?.error) {
		return `Invalid test: ${checked.error}`;
	}
	return checked && !checked.test ? 'Invalid test: the file does not define a test.' : null;
}

function isRunOfAnotherVersion(run: TestHistoryRun, currentHash: string | undefined): boolean {
	const ranHash = run.results.at(0)?.testHash;
	return !!currentHash && !!ranHash && ranHash !== currentHash;
}
