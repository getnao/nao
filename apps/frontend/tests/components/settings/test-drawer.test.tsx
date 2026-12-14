// @vitest-environment jsdom

import { QueryClientProvider } from '@tanstack/react-query';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { stubResizeObserver } from '../../helpers/browser-stubs';
import { createTestQueryClient } from '../../helpers/query-client';
import { TestDrawerLayout } from '@/components/settings/test-drawer';
import { TooltipProvider } from '@/components/ui/tooltip';

stubResizeObserver();

vi.stubGlobal(
	'CSSStyleSheet',
	class {
		cssRules: string[] = [];
		insertRule(rule: string) {
			this.cssRules.push(rule);
		}
		deleteRule() {
			this.cssRules.pop();
		}
		replaceSync() {}
	},
);

Object.defineProperty(document, 'adoptedStyleSheets', { value: [], writable: true });

const mocks = vi.hoisted(() => ({ listRuns: vi.fn(), startRun: vi.fn() }));

vi.mock('@/main', () => ({
	trpc: {
		project: {
			getCurrent: { queryOptions: () => ({ queryKey: ['project'], queryFn: () => ({ id: 'project-1' }) }) },
			getDefaultChatModel: {
				queryOptions: () => ({
					queryKey: ['default-model'],
					queryFn: () => ({ provider: 'anthropic', modelId: 'claude-sonnet-5' }),
				}),
			},
			listAvailableTranscribeModels: { queryOptions: () => ({ queryKey: ['models'], queryFn: () => [] }) },
		},
		testRun: {
			getModelStats: { queryOptions: () => ({ queryKey: ['model-stats'], queryFn: () => [] }) },
			listUpstreamRepos: { queryOptions: () => ({ queryKey: ['upstream-repos'], queryFn: () => [] }) },
			getDefaultReasoningEfforts: {
				queryOptions: () => ({ queryKey: ['default-reasoning-efforts'], queryFn: () => [] }),
			},
			startRun: { mutationOptions: (options: object) => ({ mutationFn: mocks.startRun, ...options }) },
			cancelRun: { mutationOptions: (options: object) => ({ mutationFn: vi.fn(), ...options }) },
			validateTestFile: { mutationOptions: (options: object) => ({ mutationFn: vi.fn(), ...options }) },
			listRuns: {
				queryOptions: () => ({ queryKey: ['test-runs'], queryFn: mocks.listRuns }),
				queryKey: () => [],
			},
			getDraftContext: {
				queryOptions: () => ({ queryKey: ['draft-context'], queryFn: () => ({ status: 'unavailable' }) }),
				queryKey: () => ['draft-context'],
			},
			listTests: {
				queryOptions: () => ({
					queryKey: ['tests'],
					queryFn: () => ({
						tests: [
							{ path: 'sales/revenue.yml', name: 'Revenue by month', tags: [] },
							{ path: 'churn.yml', name: 'churn', tags: [] },
							{ path: 'orders.yml', name: 'Orders count', tags: [] },
						],
						settings: { models: null, attempts: 1, threads: null, errors: [] },
					}),
				}),
				queryKey: () => ['tests'],
			},
			getTestHistory: { queryKey: () => ['test-history'] },
			getRun: { queryKey: () => ['test-run'] },
			listSchedules: {
				queryOptions: () => ({
					queryKey: ['test-schedules'],
					queryFn: () => ({ schedules: [], timezone: 'UTC' }),
				}),
			},
		},
		contextExplorer: {
			getChangedFiles: { queryOptions: () => ({ queryKey: ['changed-files'], queryFn: () => [] }) },
			getRepositoryStatus: {
				queryOptions: () => ({ queryKey: ['repository-status'], queryFn: () => ({ branches: null }) }),
			},
		},
	},
}));

const RUNNING_RUN = { id: 'run-1', status: 'running', trigger: 'comparison', completedAttempts: 1, totalAttempts: 4 };
const QUEUED_RUN = {
	id: 'run-2',
	status: 'queued',
	trigger: 'manual',
	selection: ['revenue.yml'],
	completedAttempts: 0,
	totalAttempts: 1,
	createdAt: new Date(),
};

describe('TestDrawerLayout', () => {
	beforeEach(() => {
		localStorage.clear();
		mocks.listRuns.mockResolvedValue([RUNNING_RUN]);
	});

	afterEach(cleanup);

	it('keeps the editor above a bar with all the tests first, then a tab per opened test, named after it', async () => {
		renderDrawer({ testTabs: ['/tests/sales/revenue.yml', '/tests/churn.yml', '/tests/new.yml'] });

		expect(screen.getByText('Editor')).toBeTruthy();
		await waitFor(() =>
			expect(screen.getAllByRole('tab').map((tab) => tab.textContent)).toEqual([
				'All tests (3)',
				'Revenue by month',
				'churn',
				'new.yml',
			]),
		);
		await waitFor(() => expect(screen.getByText('Comparing 1/4')).toBeTruthy());
	});

	it('offers to run the tests from the bar, even while the drawer is collapsed', async () => {
		mocks.listRuns.mockResolvedValue([]);
		renderDrawer({});

		expect(await screen.findByRole('button', { name: 'Run 3 tests' })).toBeTruthy();
		expect(screen.getByRole('button', { name: 'Models to test' }).textContent).toBe('claude-sonnet-5');
	});

	it('lists the active runs from the bar, with who started them, while more runs can be queued', async () => {
		mocks.listRuns.mockResolvedValue([
			{ ...RUNNING_RUN, triggeredByName: 'Christophe', threads: 3 },
			{ ...QUEUED_RUN, triggeredByName: 'Marie', threads: 3 },
		]);
		renderDrawer({});

		fireEvent.click(await screen.findByRole('button', { name: 'Comparing 1/4 · 1 queued' }));

		expect(screen.getByText('· Christophe')).toBeTruthy();
		expect(screen.getByText('· Marie')).toBeTruthy();
		expect(screen.getByText('queued #1')).toBeTruthy();
		expect(screen.getAllByRole('button', { name: 'Cancel the run' })).toHaveLength(2);
		expect(screen.getByRole('button', { name: 'Run 3 tests' }).hasAttribute('disabled')).toBe(false);
	});

	it('switches to another tab, but not to the one already shown', () => {
		const onSelectTab = vi.fn();
		renderDrawer({
			testTabs: ['/tests/revenue.yml', '/tests/churn.yml'],
			activeTestPath: '/tests/revenue.yml',
			onSelectTab,
		});

		fireEvent.click(screen.getByRole('tab', { name: 'revenue.yml' }));
		expect(onSelectTab).not.toHaveBeenCalled();

		fireEvent.click(screen.getByRole('tab', { name: 'churn.yml' }));
		expect(onSelectTab).toHaveBeenLastCalledWith('/tests/churn.yml');

		fireEvent.click(screen.getByRole('tab', { name: /^All tests/ }));
		expect(onSelectTab).toHaveBeenLastCalledWith(null);
	});

	it('shows again the run opened in the All tests tab when coming back from a test', () => {
		const onSelectTab = vi.fn();
		const { rerender } = renderDrawer({ selectedRunId: 'run-1', onSelectTab });

		rerender(
			buildDrawer({
				testTabs: ['/tests/churn.yml'],
				activeTestPath: '/tests/churn.yml',
				onSelectTab,
			}),
		);
		fireEvent.click(screen.getByRole('tab', { name: /^All tests/ }));

		expect(onSelectTab).toHaveBeenLastCalledWith(null, 'run-1');
	});

	it('runs the test of a tab from its icon, showing its tab', async () => {
		mocks.listRuns.mockResolvedValue([]);
		mocks.startRun.mockResolvedValue({ id: 'run-new' });
		const onSelectTab = vi.fn();
		renderDrawer({
			testTabs: ['/tests/revenue.yml', '/tests/sales/churn.yml'],
			activeTestPath: '/tests/revenue.yml',
			onSelectTab,
		});

		const runButtons = await screen.findAllByRole('button', { name: 'Run this test' });
		await waitFor(() => expect(runButtons[1].getAttribute('aria-disabled')).toBe('false'));
		fireEvent.click(runButtons[1]);

		expect(onSelectTab).toHaveBeenLastCalledWith('/tests/sales/churn.yml');
		await waitFor(() => expect(mocks.startRun).toHaveBeenCalled());
		expect(mocks.startRun.mock.calls[0][0]).toEqual({
			mode: 'production',
			target: { paths: ['sales/churn.yml'] },
			models: [{ provider: 'anthropic', modelId: 'claude-sonnet-5' }],
			attempts: 1,
			threads: 3,
		});
	});

	it('closes a test tab with its cross or a middle click, but never all the tests', () => {
		const onCloseTab = vi.fn();
		renderDrawer({ testTabs: ['/tests/revenue.yml', '/tests/churn.yml'], onCloseTab });

		fireEvent.click(screen.getByRole('button', { name: 'Close /tests/revenue.yml' }));
		expect(onCloseTab).toHaveBeenLastCalledWith('/tests/revenue.yml');

		fireEvent(
			screen.getByRole('tab', { name: 'churn.yml' }),
			new MouseEvent('auxclick', { bubbles: true, button: 1 }),
		);
		expect(onCloseTab).toHaveBeenLastCalledWith('/tests/churn.yml');
		expect(screen.queryByRole('button', { name: /Close All tests/ })).toBeNull();
	});
});

interface DrawerOptions {
	testTabs?: string[];
	activeTestPath?: string | null;
	selectedRunId?: string | null;
	onSelectTab?: (testPath: string | null, runId?: string) => void;
	onCloseTab?: (testPath: string) => void;
}

const queryClient = createTestQueryClient();

function renderDrawer(options: DrawerOptions) {
	queryClient.clear();
	return render(buildDrawer(options));
}

function buildDrawer({
	testTabs = [],
	activeTestPath = null,
	selectedRunId = null,
	onSelectTab = vi.fn(),
	onCloseTab = vi.fn(),
}: DrawerOptions) {
	return (
		<QueryClientProvider client={queryClient}>
			<TooltipProvider>
				<TestDrawerLayout
					testTabs={testTabs}
					activeTestPath={activeTestPath}
					activeTestFile={null}
					selectedRunId={selectedRunId}
					openRequestId={0}
					onSelectTab={onSelectTab}
					onCloseTab={onCloseTab}
					onMoveTab={vi.fn()}
					onSelectRun={vi.fn()}
					onOpenTest={vi.fn()}
				>
					<div>Editor</div>
				</TestDrawerLayout>
			</TooltipProvider>
		</QueryClientProvider>
	);
}
