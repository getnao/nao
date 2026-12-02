import { pluralize } from '@nao/shared';
import { TESTS_FOLDER } from '@nao/shared/test-paths';
import { ChevronDown, FilePen, GitCompareArrows, ListPlus, Play } from 'lucide-react';
import type { ReactNode } from 'react';

import type { DraftContext, RunQueue, TestDefinition } from '@/components/settings/test-run-types';
import type { TestFileValidationState } from '@/hooks/use-test-file-validation';
import type { ContextRunMode } from '@/hooks/use-test-run-start';
import type { TestRunSettings } from '@/hooks/use-test-run-settings';
import type { UpstreamTestSource } from '@/hooks/use-upstream-test-source';
import { TestModelPicker } from '@/components/settings/test-model-picker';
import { BranchName, getMainBranch } from '@/components/settings/test-run-labels';
import { TestUpstreamPicker } from '@/components/settings/test-upstream-picker';
import { Button } from '@/components/ui/button';
import {
	DropdownMenu,
	DropdownMenuContent,
	DropdownMenuItem,
	DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Spinner } from '@/components/ui/spinner';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import {
	describeChanges,
	describeQueueWait,
	useContextRunMode,
	useTestFileRun,
	useTestRunStart,
} from '@/hooks/use-test-run-start';
import { getShortcutLabel } from '@/lib/keyboard-shortcuts';

interface ContextRunAction {
	label: ReactNode;
	tooltip: ReactNode;
}

const CONTEXT_RUN_MODE_ICONS: Record<ContextRunMode, ReactNode> = {
	compare: <GitCompareArrows className='size-3.5' />,
	changes: <FilePen className='size-3.5' />,
	production: <Play className='size-3.5' />,
};

interface RunActionsBaseProps {
	settings: TestRunSettings;
	draft: DraftContext | null;
	runQueue: RunQueue;
	onRunStarted: (run: { id: string }) => void;
}

export interface SuiteRunScope {
	/** The tests to run, or undefined for the whole suite. */
	paths: string[] | undefined;
	testCount: number;
	/** Names the scope in the button, such as "6 tests" or "2 selected". */
	label: string;
}

export function SuiteRunActions({
	settings,
	draft,
	runQueue,
	scope,
	tests,
	onRunStarted,
}: RunActionsBaseProps & {
	scope: SuiteRunScope;
	tests?: TestDefinition[];
}) {
	const testRun = useTestRunStart({
		target: { paths: scope.paths },
		blockedReason: scope.testCount === 0 ? `Add a test to the ${TESTS_FOLDER}/ folder first.` : null,
		settings,
		draft,
		runQueue,
		onRunStarted,
	});
	const verb = settings.models.length > 1 ? 'Benchmark' : 'Run';
	const mainBranch = <BranchName name={getMainBranch(draft)} className='text-current' />;
	const changes = <ChangesName upstream={testRun.upstream} />;

	return (
		<RunActionsRow
			error={testRun.error}
			picker={
				<>
					<TestUpstreamPicker />
					<TestModelPicker
						settings={settings}
						testCount={scope.testCount}
						variantCount={testRun.mode === 'compare' ? 2 : 1}
						schedulableTests={tests}
					/>
				</>
			}
		>
			{testRun.hasContextChanges ? (
				<ContextRunButton
					mainBranch={mainBranch}
					changes={changes}
					actions={{
						compare: {
							label: (
								<>
									Compare {scope.label} with {mainBranch}
								</>
							),
							tooltip: (
								<>
									Runs the tests on {mainBranch} and with {changes}, side by side, to see which ones
									the changes break or fix.
								</>
							),
						},
						changes: {
							label: (
								<>
									Run {scope.label} with {changes}
								</>
							),
							tooltip: <>Runs the tests with {changes} only.</>,
						},
						production: {
							label: (
								<>
									Run {scope.label} on {mainBranch}
								</>
							),
							tooltip: <>Runs the tests on {mainBranch} only.</>,
						},
					}}
					runsAhead={testRun.runsAhead}
					disabledReason={testRun.disabledReason}
					isStarting={testRun.isStarting}
					onRun={testRun.run}
				/>
			) : (
				<StartButton
					icon={<Play className='size-3.5' />}
					label={`${verb} ${scope.label}`}
					tooltip={<>Runs the tests on {mainBranch}.</>}
					runsAhead={testRun.runsAhead}
					disabledReason={testRun.disabledReason}
					isStarting={testRun.isStarting}
					onClick={testRun.run}
				/>
			)}
		</RunActionsRow>
	);
}

/** Runs the test open in the editor, as it is there, from the drawer's tab row. */
export function TestFileRunActions({
	settings,
	draft,
	runQueue,
	testFile,
	validation,
	onRunStarted,
}: RunActionsBaseProps & { testFile: { path: string; content: string }; validation: TestFileValidationState }) {
	const testRun = useTestFileRun({
		testPath: testFile.path,
		testFile,
		isTestFileInvalid: !validation.validation?.test,
		settings,
		draft,
		runQueue,
		onRunStarted,
	});
	const contextChangeCount = draft?.changes.length ?? 0;
	const changes = testRun.upstream ? (
		<ChangesName upstream={testRun.upstream} />
	) : (
		`your ${contextChangeCount} changed ${pluralize('file', contextChangeCount)}`
	);
	const mainBranch = <BranchName name={getMainBranch(draft)} className='text-current' />;

	return (
		<RunActionsRow
			error={testRun.error}
			picker={
				<>
					<TestUpstreamPicker />
					<TestModelPicker
						settings={settings}
						testCount={1}
						variantCount={testRun.mode === 'compare' ? 2 : 1}
					/>
				</>
			}
		>
			{testRun.hasContextChanges ? (
				<ContextRunButton
					mainBranch={mainBranch}
					changes={<ChangesName upstream={testRun.upstream} />}
					actions={{
						compare: {
							label: <>Compare with {mainBranch}</>,
							tooltip: (
								<>
									Runs this test, as it is in the editor, side by side on {mainBranch} and with{' '}
									{changes}.
								</>
							),
						},
						changes: {
							label: (
								<>
									Run with <ChangesName upstream={testRun.upstream} />
								</>
							),
							tooltip: <>Runs this test, as it is in the editor, with {changes} only.</>,
						},
						production: {
							label: <>Run on {mainBranch}</>,
							tooltip: <>Runs this test, as it is in the editor, on {mainBranch} only.</>,
						},
					}}
					runsAhead={testRun.runsAhead}
					disabledReason={testRun.disabledReason}
					isStarting={testRun.isStarting}
					onRun={testRun.run}
				/>
			) : (
				<StartButton
					icon={<Play className='size-3.5' />}
					label='Run test'
					tooltip={<>Runs this test, as it is in the editor, on {mainBranch}.</>}
					runsAhead={testRun.runsAhead}
					disabledReason={testRun.disabledReason}
					isStarting={testRun.isStarting}
					onClick={testRun.run}
				/>
			)}
		</RunActionsRow>
	);
}

function RunActionsRow({
	error,
	picker,
	children,
}: {
	error: string | undefined;
	picker: ReactNode;
	children: ReactNode;
}) {
	return (
		<div className='flex min-w-0 items-center gap-2'>
			{error && (
				<span className='max-w-72 truncate text-destructive' title={error}>
					{error}
				</span>
			)}
			{picker}
			{children}
		</div>
	);
}

/** Shows a queue icon, and says so, when the run it starts waits for the active ones. */
function StartButton({
	icon,
	label,
	tooltip,
	runsAhead,
	disabledReason,
	isStarting,
	onClick,
	className,
}: {
	icon: ReactNode;
	label: ReactNode;
	tooltip: ReactNode;
	runsAhead: number;
	disabledReason: string | null;
	isStarting: boolean;
	onClick: () => void;
	className?: string;
}) {
	const shownIcon = runsAhead > 0 ? <ListPlus className='size-3.5' /> : icon;
	useKeyboardShortcuts({
		'run-tests': () => {
			if (disabledReason === null) {
				onClick();
			}
		},
	});

	return (
		<SimpleTooltip
			content={
				disabledReason ?? (
					<span className='flex flex-col'>
						<span>
							{tooltip} ({getShortcutLabel('run-tests')})
						</span>
						{runsAhead > 0 && <span className='opacity-70'>{describeQueueWait(runsAhead)}</span>}
					</span>
				)
			}
			side='top'
		>
			<span className='shrink-0'>
				<Button
					type='button'
					size='pill'
					className={className}
					disabled={disabledReason !== null}
					onClick={onClick}
				>
					{isStarting ? <Spinner className='size-3.5' /> : shownIcon}
					<span>{label}</span>
				</Button>
			</span>
		</SimpleTooltip>
	);
}

/**
 * Starts a run on the main branch, with the user's changes, or both side by side. Picking another way to run in the
 * menu makes it the button's action, remembered in this browser.
 */
function ContextRunButton({
	mainBranch,
	changes,
	actions,
	runsAhead,
	disabledReason,
	isStarting,
	onRun,
}: {
	mainBranch: ReactNode;
	changes: ReactNode;
	actions: Record<ContextRunMode, ContextRunAction>;
	runsAhead: number;
	disabledReason: string | null;
	isStarting: boolean;
	onRun: () => void;
}) {
	const [selectedMode, setMode] = useContextRunMode();
	const action = actions[selectedMode];
	const otherModes = (Object.keys(CONTEXT_RUN_MODE_ICONS) as ContextRunMode[]).filter(
		(other) => other !== selectedMode,
	);

	return (
		<span className='flex shrink-0 items-center'>
			<StartButton
				icon={CONTEXT_RUN_MODE_ICONS[selectedMode]}
				label={action.label}
				tooltip={action.tooltip}
				runsAhead={runsAhead}
				disabledReason={disabledReason}
				isStarting={isStarting}
				onClick={onRun}
				className='rounded-r-none'
			/>
			<DropdownMenu>
				<DropdownMenuTrigger asChild>
					<Button
						type='button'
						size='pill'
						className='rounded-l-none border-l border-l-primary-foreground/25 pr-2.5 pl-2'
						disabled={disabledReason !== null}
						aria-label='More ways to run'
					>
						<ChevronDown className='size-3.5' />
					</Button>
				</DropdownMenuTrigger>
				<DropdownMenuContent align='end' className='text-xs'>
					{otherModes.map((other) => (
						<DropdownMenuItem key={other} onSelect={() => setMode(other)}>
							{CONTEXT_RUN_MODE_ICONS[other]}
							<span>
								<ContextRunMenuLabel mode={other} mainBranch={mainBranch} changes={changes} />
							</span>
						</DropdownMenuItem>
					))}
				</DropdownMenuContent>
			</DropdownMenu>
		</span>
	);
}

function ContextRunMenuLabel({
	mode,
	mainBranch,
	changes,
}: {
	mode: ContextRunMode;
	mainBranch: ReactNode;
	changes: ReactNode;
}) {
	switch (mode) {
		case 'compare':
			return <>Compare with {mainBranch}</>;
		case 'changes':
			return <>Run with {changes} only</>;
		case 'production':
			return <>Run on {mainBranch} only</>;
	}
}

/** The upstream branch tested, or the user's File Explorer changes. */
function ChangesName({ upstream }: { upstream: UpstreamTestSource | null }) {
	return upstream ? <BranchName name={describeChanges(upstream)} className='text-current' /> : <>your changes</>;
}
