// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { stubResizeObserver, stubScrollIntoView } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';
import { openDropdownMenu } from '../../helpers/dropdown-menu';
import type { ReactNode } from 'react';

import type { DraftContext, RunQueue, TestRunSummary } from '@/components/settings/test-run-types';
import type { TestFileValidationState } from '@/hooks/use-test-file-validation';
import type { TestRunSettings } from '@/hooks/use-test-run-settings';
import { SuiteRunActions, TestFileRunActions } from '@/components/settings/test-run-actions';
import { TooltipProvider } from '@/components/ui/tooltip';
import { FileExplorerWorktreeProvider } from '@/contexts/file-explorer-worktree';
import { isMac } from '@/lib/platform';

const EMPTY_QUEUE: RunQueue = { runs: [], maxConcurrentThreads: null };

const mocks = vi.hoisted(() => ({
	startRun: vi.fn(),
	cancelRun: vi.fn(),
	listUpstreamRepos: vi.fn(),
	listUpstreamBranches: vi.fn(),
	getRepositoryStatus: vi.fn(),
	listBranches: vi.fn(),
	switchBranch: vi.fn(),
}));

vi.mock('@/lib/active-project', async (importOriginal) => ({
	...(await importOriginal<object>()),
	useActiveProjectId: () => null,
}));

vi.mock('@/main', () => ({
	trpc: {
		contextExplorer: {
			getRepositoryStatus: {
				queryOptions: () => ({ queryKey: ['repository-status'], queryFn: mocks.getRepositoryStatus }),
				queryKey: () => ['repository-status'],
			},
			getChangedFiles: {
				queryOptions: () => ({ queryKey: ['changed-files'], queryFn: () => [] }),
				queryKey: () => ['changed-files'],
			},
			listBranches: { queryOptions: () => ({ queryKey: ['branches'], queryFn: mocks.listBranches }) },
			switchBranch: { mutationOptions: mutationOptions(mocks.switchBranch) },
			suggestBranchName: { queryKey: () => ['suggest-branch-name'] },
			getLiveContextPullHistory: { queryKey: () => ['context-pull-history'] },
			getFileTree: { queryKey: () => ['file-tree'] },
			readFile: { queryKey: () => ['read-file'] },
			getFileDiff: { queryKey: () => ['file-diff'] },
			searchContent: { queryKey: () => ['search-content'] },
			getFileSummaries: { queryKey: () => ['file-summaries'] },
			getRecentChanges: { queryKey: () => ['recent-changes'] },
		},
		project: {
			getWarehouseConfigSummaries: { queryKey: () => ['warehouse-config-summaries'] },
			listAvailableTranscribeModels: { queryOptions: () => ({ queryKey: ['models'], queryFn: () => [] }) },
		},
		testRun: {
			getModelStats: { queryOptions: () => ({ queryKey: ['model-stats'], queryFn: () => [] }) },
			getDefaultReasoningEfforts: {
				queryOptions: () => ({ queryKey: ['default-reasoning-efforts'], queryFn: () => [] }),
			},
			listRuns: { queryKey: () => ['test-runs'] },
			listUpstreamRepos: {
				queryOptions: () => ({ queryKey: ['upstream-repos'], queryFn: mocks.listUpstreamRepos }),
			},
			listUpstreamBranches: {
				queryOptions: (input: { repo: string }) => ({
					queryKey: ['upstream-branches', input.repo],
					queryFn: () => mocks.listUpstreamBranches(input),
				}),
			},
			startRun: { mutationOptions: mutationOptions(mocks.startRun) },
			cancelRun: { mutationOptions: mutationOptions(mocks.cancelRun) },
		},
	},
}));

const TEST_FILE = { path: '/tests/revenue.yml', content: 'name: revenue\nprompt: What is the revenue?' };
const MODELS = [
	{ provider: 'anthropic', modelId: 'claude-sonnet-5' },
	{ provider: 'anthropic', modelId: 'claude-haiku-5' },
] as TestRunSettings['models'];
const VALID: TestFileValidationState = {
	validation: { test: {}, error: null },
	error: undefined,
} as TestFileValidationState;

describe('TestFileRunActions', () => {
	beforeEach(() => {
		stubResizeObserver();
		stubScrollIntoView();
		vi.clearAllMocks();
		mocks.startRun.mockResolvedValue({ id: 'run-new' });
		mocks.listUpstreamRepos.mockResolvedValue([]);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
	});

	it('runs the test as it is in the editor, with the picked models and attempts', async () => {
		const onRunStarted = vi.fn();
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={draftWith([])}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={onRunStarted}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Run test' }));

		await waitFor(() => expect(onRunStarted.mock.calls[0]?.[0]).toEqual({ id: 'run-new' }));
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'production',
			target: { testFile: TEST_FILE },
			models: MODELS,
			attempts: 3,
			threads: 6,
		});
		expect(screen.getByRole('button', { name: 'Models to test' }).textContent).toBe('2 models · ×3');
	});

	it.each([
		['the context', 'RULES.md'],
		['only a test', 'tests/margin.yml'],
	])('compares the edited test with the default branch when %s changed', async (_changed, changedPath) => {
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={draftWith([changedPath])}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Compare with release' }));

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'compare',
			target: { testFile: TEST_FILE },
			models: MODELS,
			attempts: 3,
			threads: 6,
		});
		expect(screen.getByRole('button', { name: 'More ways to run' })).toBeTruthy();
	});

	it('estimates both contexts only when the run compares them', async () => {
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={draftWith(['RULES.md'])}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={vi.fn()}
			/>,
		);

		openDropdownMenu(screen.getByRole('button', { name: 'More ways to run' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Run with your changes only' }));
		fireEvent.click(screen.getByRole('button', { name: 'Models to test' }));

		expect(await screen.findByText('6 answers')).toBeTruthy();
		expect(screen.queryByText(/2 contexts/)).toBeNull();
	});

	it('makes the picked way to run the button action for the next click', async () => {
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={draftWith(['RULES.md'])}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={vi.fn()}
			/>,
		);

		openDropdownMenu(screen.getByRole('button', { name: 'More ways to run' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: 'Run with your changes only' }));
		expect(mocks.startRun).not.toHaveBeenCalled();

		fireEvent.click(await screen.findByRole('button', { name: 'Run with your changes' }));

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalledTimes(1));
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'changes',
			target: { testFile: TEST_FILE },
			models: MODELS,
			attempts: 3,
			threads: 6,
		});
	});

	it('starts the button action with the run shortcut, from anywhere on the page', async () => {
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={draftWith(['RULES.md'])}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={vi.fn()}
			/>,
		);

		pressRunShortcut();

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.startRun.mock.calls[0][0]).toMatchObject({ mode: 'compare' });
	});

	it('does not run an invalid test', () => {
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={null}
				runQueue={EMPTY_QUEUE}
				testFile={TEST_FILE}
				validation={{ validation: { test: null, error: 'prompt is required' }, error: undefined }}
				onRunStarted={vi.fn()}
			/>,
		);

		expect(screen.getByRole('button', { name: 'Run test' }).hasAttribute('disabled')).toBe(true);

		pressRunShortcut();
		expect(mocks.startRun).not.toHaveBeenCalled();
	});

	it('queues a run behind the run in progress instead of blocking it', async () => {
		mocks.startRun.mockResolvedValue({ id: 'run-new' });
		renderWithProviders(
			<TestFileRunActions
				settings={settings()}
				draft={null}
				runQueue={{
					runs: [{ id: 'run-1', status: 'running', threads: 3 } as TestRunSummary],
					maxConcurrentThreads: null,
				}}
				testFile={TEST_FILE}
				validation={VALID}
				onRunStarted={vi.fn()}
			/>,
		);

		const runButton = screen.getByRole('button', { name: 'Run test' });
		expect(runButton.hasAttribute('disabled')).toBe(false);
		fireEvent.click(runButton);
		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
	});
});

describe('SuiteRunActions', () => {
	beforeEach(() => {
		stubResizeObserver();
		stubScrollIntoView();
		vi.clearAllMocks();
		mocks.startRun.mockResolvedValue({ id: 'run-new' });
		mocks.listUpstreamRepos.mockResolvedValue([]);
	});

	afterEach(() => {
		cleanup();
		localStorage.clear();
	});

	it('compares the tests with a branch of a synced repository picked in the menu', async () => {
		mocks.listUpstreamRepos.mockResolvedValue([
			{ name: 'business', url: 'https://github.com/acme/business', branch: 'main' },
		]);
		mocks.listUpstreamBranches.mockResolvedValue({
			branches: [repoBranch('main'), repoBranch('analyst/net-revenue')],
			canFilterMine: false,
		});
		renderWithProviders(
			<SuiteRunActions
				settings={settings()}
				draft={null}
				runQueue={EMPTY_QUEUE}
				scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
				onRunStarted={vi.fn()}
			/>,
		);

		openDropdownMenu(await screen.findByRole('button', { name: 'Changes to test against production' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: /business/ }));
		fireEvent.click(await screen.findByRole('option', { name: /analyst\/net-revenue/ }));
		fireEvent.click(await screen.findByRole('button', { name: 'Compare 6 tests with main' }));

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.listUpstreamBranches).toHaveBeenCalledWith({ repo: 'business' });
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'compare',
			target: { paths: undefined },
			models: MODELS,
			attempts: 3,
			threads: 6,
			upstream: { repo: 'business', branch: 'analyst/net-revenue' },
		});
	});

	it('switches the File Explorer to another branch of the context repo, then tests its changes', async () => {
		localStorage.setItem('nao-test-upstream-source', JSON.stringify({ repo: 'business', branch: 'analyst/x' }));
		mocks.listUpstreamRepos.mockResolvedValue([{ name: 'business', branch: 'main' }]);
		mocks.getRepositoryStatus.mockResolvedValue({
			gitUnavailableReason: null,
			branches: { currentBranch: 'main', defaultBranch: 'main' },
		});
		mocks.listBranches.mockResolvedValue({
			branches: [repoBranch('main'), repoBranch('alice/orders')],
			canFilterMine: true,
		});
		mocks.switchBranch.mockResolvedValue(undefined);
		const onRepositoryChanged = vi.fn();
		renderWithProviders(
			<FileExplorerWorktreeProvider value={{ hasUnsavedFileChanges: false, onRepositoryChanged }}>
				<SuiteRunActions
					settings={settings()}
					draft={null}
					runQueue={EMPTY_QUEUE}
					scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
					onRunStarted={vi.fn()}
				/>
			</FileExplorerWorktreeProvider>,
		);

		openDropdownMenu(await screen.findByRole('button', { name: 'Changes to test against production' }));
		fireEvent.click(await screen.findByRole('menuitem', { name: /File Explorer branch/ }));
		fireEvent.click(await screen.findByRole('option', { name: /alice\/orders/ }));

		await waitFor(() => expect(onRepositoryChanged).toHaveBeenCalled());
		expect(mocks.switchBranch.mock.calls[0][0]).toEqual({ branch: 'alice/orders' });
		expect(localStorage.getItem('nao-test-upstream-source')).toBe('null');
	});

	it('offers the branches of the context repo when no repository is synced', async () => {
		mocks.listUpstreamRepos.mockResolvedValue([]);
		mocks.getRepositoryStatus.mockResolvedValue({
			gitUnavailableReason: null,
			branches: { currentBranch: 'main', defaultBranch: 'main' },
		});
		renderWithProviders(
			<FileExplorerWorktreeProvider value={{ hasUnsavedFileChanges: false, onRepositoryChanged: vi.fn() }}>
				<SuiteRunActions
					settings={settings()}
					draft={null}
					runQueue={EMPTY_QUEUE}
					scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
					onRunStarted={vi.fn()}
				/>
			</FileExplorerWorktreeProvider>,
		);

		openDropdownMenu(await screen.findByRole('button', { name: 'Changes to test against production' }));

		expect(await screen.findByRole('menuitem', { name: /File Explorer branch/ })).toBeTruthy();
		expect(screen.queryByText('A branch of a synced repo')).toBeNull();
	});

	it('waits for the synced repositories before running a saved branch', async () => {
		localStorage.setItem('nao-test-upstream-source', JSON.stringify({ repo: 'business', branch: 'analyst/x' }));
		mocks.listUpstreamRepos.mockReturnValue(new Promise(() => {}));
		renderWithProviders(
			<SuiteRunActions
				settings={settings({ models: MODELS.slice(0, 1), attempts: 1 })}
				draft={null}
				runQueue={EMPTY_QUEUE}
				scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
				onRunStarted={vi.fn()}
			/>,
		);

		const runButton = await screen.findByRole('button', { name: /6 tests/ });
		expect(runButton.hasAttribute('disabled')).toBe(true);
		pressRunShortcut();
		expect(mocks.startRun).not.toHaveBeenCalled();
	});

	it('ignores a branch picked in a repository this project does not sync', async () => {
		localStorage.setItem('nao-test-upstream-source', JSON.stringify({ repo: 'gone', branch: 'analyst/old' }));
		renderWithProviders(
			<SuiteRunActions
				settings={settings({ models: MODELS.slice(0, 1), attempts: 1 })}
				draft={null}
				runQueue={EMPTY_QUEUE}
				scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
				onRunStarted={vi.fn()}
			/>,
		);

		fireEvent.click(await screen.findByRole('button', { name: 'Run 6 tests' }));

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.startRun.mock.calls[0][0]).toMatchObject({ mode: 'production', upstream: undefined });
	});

	it('benchmarks the picked tests on every picked model', async () => {
		renderWithProviders(
			<SuiteRunActions
				settings={settings()}
				draft={null}
				runQueue={EMPTY_QUEUE}
				scope={{ paths: ['revenue.yml', 'churn.yml'], testCount: 2, label: '2 selected' }}
				onRunStarted={vi.fn()}
			/>,
		);

		fireEvent.click(screen.getByRole('button', { name: 'Benchmark 2 selected' }));

		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'production',
			target: { paths: ['revenue.yml', 'churn.yml'] },
			models: MODELS,
			attempts: 3,
			threads: 6,
		});
	});

	it('runs the whole suite on one model', () => {
		renderWithProviders(
			<SuiteRunActions
				settings={settings({ models: MODELS.slice(0, 1), attempts: 1 })}
				draft={null}
				runQueue={EMPTY_QUEUE}
				scope={{ paths: undefined, testCount: 6, label: '6 tests' }}
				onRunStarted={vi.fn()}
			/>,
		);

		expect(screen.getByRole('button', { name: 'Run 6 tests' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Models to test' }).textContent).toBe('claude-sonnet-5');
	});
});

function settings(overrides: Partial<TestRunSettings> = {}): TestRunSettings {
	return {
		models: MODELS,
		attempts: 3,
		threads: 6,
		isCustom: true,
		isLoading: false,
		update: vi.fn(),
		reset: vi.fn(),
		...overrides,
	};
}

function draftWith(paths: string[]): DraftContext {
	return {
		status: 'available',
		storage: 'git',
		branch: 'improve-revenue',
		productionBranch: 'release',
		changes: paths.map((path) => ({ path, kind: 'modified' as const })),
		excludedChanges: [],
		outdatedPaths: [],
	} as unknown as DraftContext;
}

function renderWithProviders(children: ReactNode) {
	const queryClient = createTestQueryClient();
	return render(
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>{children}</TooltipProvider>
		</QueryClientProvider>,
	);
}

function pressRunShortcut() {
	fireEvent.keyDown(document, { key: 'e', ctrlKey: !isMac, metaKey: isMac });
}

function mutationOptions(mutationFn: (input: unknown) => Promise<unknown>) {
	return (options: object) => ({ mutationFn, ...options });
}

function repoBranch(name: string) {
	return { name, commit: `${name}-sha`, author: null, committedAt: null, isMine: false };
}
