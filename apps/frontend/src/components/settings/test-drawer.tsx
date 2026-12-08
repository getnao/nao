import { formatLocaleText } from '@/contexts/locale.provider';
import { useLocale } from '@/contexts/locale.provider';
import { toExplorerTestPath } from '@nao/shared/test-paths';
import { ChevronDown, ChevronUp } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useDefaultLayout, usePanelRef } from 'react-resizable-panels';
import type { ReactNode } from 'react';

import type { TestDefinition } from '@/components/settings/test-run-types';
import type { TestFilters } from '@/components/settings/test-suite-filter-menu';
import type { TestFileValidationState } from '@/hooks/use-test-file-validation';
import { EditorTab, SortableTabs, TAB_BAR_HEIGHT, TabBar } from '@/components/settings/sortable-tabs';
import { RunsColumnWidthContext, useRunsColumnWidthState } from '@/components/settings/test-drawer-layout';
import { SuiteRunActions, TestFileRunActions } from '@/components/settings/test-run-actions';
import { RunQueueStatus } from '@/components/settings/test-run-queue';
import { NO_TEST_FILTERS } from '@/components/settings/test-suite-filter-menu';
import { getSuiteRunScope, TestSuitePanel } from '@/components/settings/test-suite-panel';
import { TestTabRunButton } from '@/components/settings/test-tab-run-button';
import { TestWorkbench } from '@/components/settings/test-workbench';
import { Button } from '@/components/ui/button';
import { ResizablePanel, ResizablePanelGroup, ResizableSeparator } from '@/components/ui/resizable';
import { Spinner } from '@/components/ui/spinner';
import { SimpleTooltip } from '@/components/ui/tooltip';
import { useKeyboardShortcuts } from '@/hooks/use-keyboard-shortcuts';
import { useTestDrawerData } from '@/hooks/use-test-drawer-data';
import { useTestFileValidation } from '@/hooks/use-test-file-validation';
import { useTestRunSettings } from '@/hooks/use-test-run-settings';
import { getFileName } from '@/lib/file-path';
import { getShortcutLabel } from '@/lib/keyboard-shortcuts';

const DRAWER_MIN_HEIGHT = 160;
const DRAWER_OPENED_SIZE = '45%';
const DRAWER_ANIMATION_MS = 200;
const NO_TESTS: TestDefinition[] = [];

interface TestDrawerLayoutProps {
	children: ReactNode;
	/** Explorer paths of the tests opened as tabs, after the "All tests" tab. */
	testTabs: string[];
	/** The test whose tab is shown, or `null` for all the tests. */
	activeTestPath: string | null;
	/** That test as it is in the editor, once loaded. */
	activeTestFile: { path: string; content: string } | null;
	/** The run opened in the shown tab, or `null` for its default view. */
	selectedRunId: string | null;
	/** Opens the drawer again whenever it changes, even after the user closed it. */
	openRequestId: number;
	/** Shows a tab, with the run to open in it. */
	onSelectTab: (testPath: string | null, runId?: string) => void;
	onCloseTab: (testPath: string) => void;
	onMoveTab: (testPath: string, targetPath: string) => void;
	onSelectRun: (runId: string | null) => void;
	/** Opens a test, from a run of several tests when given, so its tab shows that run. */
	onOpenTest: (explorerPath: string, runId?: string) => void;
}

export function TestDrawerLayout({
	children,
	testTabs,
	activeTestPath,
	activeTestFile,
	selectedRunId,
	openRequestId,
	onSelectTab,
	onCloseTab,
	onMoveTab,
	onSelectRun,
	onOpenTest,
}: TestDrawerLayoutProps) {
	const { t: translateSettingsText } = useLocale();
	const { t } = useLocale();
	const panelRef = usePanelRef();
	const [isOpen, setIsOpen] = useState(false);
	const { groupElementRef, isAnimating, animate } = useDrawerAnimation();
	const { defaultLayout, onLayoutChanged } = useDefaultLayout({
		id: 'context-explorer-tests',
		storage: localStorage,
	});
	const { runs, runQueue, draft, tests, invalidateRuns } = useTestDrawerData();
	const runSettings = useTestRunSettings();
	const [selectedPaths, setSelectedPaths] = useState<Set<string>>(new Set());
	const [testFilters, setTestFilters] = useState<TestFilters>(NO_TEST_FILTERS);
	const [testSearch, setTestSearch] = useState('');
	const selection = {
		selectedPaths,
		onSelectedPathsChange: setSelectedPaths,
		filters: testFilters,
		onFiltersChange: setTestFilters,
		search: testSearch,
		onSearchChange: setTestSearch,
	};
	const runsColumnWidth = useRunsColumnWidthState();
	const [suiteRunId, setSuiteRunId] = useState<string | null>(null);
	const shownTestFile = activeTestPath ? activeTestFile : null;
	const validation = useTestFileValidation(shownTestFile);
	const isPanelReadyRef = useRef(false);
	const shouldOpenWhenReadyRef = useRef(false);
	const hasBeenOpenRef = useRef(false);

	/** The "All tests" tab keeps the run opened in it, to show it again when coming back from a test. */
	if (activeTestPath === null && selectedRunId !== suiteRunId) {
		setSuiteRunId(selectedRunId);
	}

	const open = useCallback(() => {
		const panel = panelRef.current;
		if (!panel || !isPanelReadyRef.current) {
			shouldOpenWhenReadyRef.current = true;
			return;
		}
		if (!panel.isCollapsed()) {
			return;
		}
		animate();
		panel.expand();
		if (!hasBeenOpenRef.current) {
			panel.resize(DRAWER_OPENED_SIZE);
		}
	}, [panelRef, animate]);

	const collapse = () => {
		animate();
		panelRef.current?.collapse();
	};

	const handleResize = () => {
		const panel = panelRef.current;
		if (!panel) {
			return;
		}
		isPanelReadyRef.current = true;
		const isCollapsed = panel.isCollapsed();
		hasBeenOpenRef.current ||= !isCollapsed;
		setIsOpen(!isCollapsed);
		if (shouldOpenWhenReadyRef.current) {
			shouldOpenWhenReadyRef.current = false;
			requestAnimationFrame(open);
		}
	};

	const toggle = () => {
		if (!isOpen) {
			open();
		} else {
			collapse();
		}
	};

	useKeyboardShortcuts({ 'toggle-test-drawer': toggle });

	const handleRunStarted = (run: { id: string }) => {
		setSelectedPaths(new Set());
		invalidateRuns();
		onSelectRun(run.id);
	};

	/** Clicking the tab already shown goes back from an opened run to the tab's own view, then closes the drawer. */
	const selectTab = (testPath: string | null) => {
		if (testPath !== activeTestPath) {
			showTab(testPath);
		} else if (isOpen && selectedRunId) {
			onSelectRun(null);
			return;
		} else if (isOpen) {
			collapse();
			return;
		}
		open();
	};

	const showTab = (testPath: string | null) => {
		if (testPath === null && suiteRunId) {
			onSelectTab(null, suiteRunId);
		} else {
			onSelectTab(testPath);
		}
	};

	const openSuiteRun = (runId: string) => {
		onSelectTab(null, runId);
	};

	const selectTabToRun = (testPath: string) => {
		if (testPath !== activeTestPath) {
			onSelectTab(testPath);
		}
	};

	useEffect(() => {
		if (activeTestPath) {
			open();
		}
	}, [activeTestPath, open]);

	useEffect(() => {
		if (selectedRunId) {
			open();
		}
	}, [selectedRunId, open]);

	useEffect(() => {
		if (openRequestId > 0) {
			open();
		}
	}, [openRequestId, open]);

	return (
		<ResizablePanelGroup
			elementRef={groupElementRef}
			orientation='vertical'
			className='h-full motion-safe:[&[data-animating]>[data-panel]]:transition-[flex-grow] motion-safe:[&[data-animating]>[data-panel]]:duration-200 motion-safe:[&[data-animating]>[data-panel]]:ease-out'
			defaultLayout={defaultLayout}
			onLayoutChanged={onLayoutChanged}
		>
			<ResizablePanel id='editor' minSize={120}>
				{children}
			</ResizablePanel>
			<ResizableSeparator />
			<ResizablePanel
				id='tests'
				panelRef={panelRef}
				collapsible
				collapsedSize={TAB_BAR_HEIGHT}
				minSize={DRAWER_MIN_HEIGHT}
				defaultSize={TAB_BAR_HEIGHT}
				onResize={handleResize}
			>
				<section className='flex h-full flex-col bg-background' aria-label={translateSettingsText("Tests")}>
					<TabBar
						label={translateSettingsText("Tests")}
						isBordered={isOpen}
						leading={
							<SimpleTooltip
								content={`${isOpen ? 'Hide' : 'Show'} the tests (${getShortcutLabel('toggle-test-drawer')})`}
								side='top'
							>
								<Button
									type='button'
									size='icon-sm'
									variant='ghost'
									className='size-7 shrink-0'
									onClick={toggle}
									aria-label={isOpen ? t("Hide the tests") : t("Show the tests")}
									aria-expanded={isOpen}
								>
									{isOpen ? <ChevronDown className='size-3.5' /> : <ChevronUp className='size-3.5' />}
								</Button>
							</SimpleTooltip>
						}
						trailing={
							<div className='ml-2 flex shrink-0 items-center gap-3'>
								<RunQueueStatus queue={runQueue} />
								{shownTestFile ? (
									<TestFileRunActions
										settings={runSettings}
										draft={draft}
										runQueue={runQueue}
										testFile={shownTestFile}
										validation={validation}
										onRunStarted={handleRunStarted}
									/>
								) : (
									!activeTestPath && (
										<SuiteRunActions
											settings={runSettings}
											draft={draft}
											runQueue={runQueue}
											scope={getSuiteRunScope(tests ?? NO_TESTS, selection)}
											tests={tests ?? NO_TESTS}
											onRunStarted={handleRunStarted}
										/>
									)
								)}
							</div>
						}
					>
						<EditorTab
							label={tests ? formatLocaleText(translateSettingsText, "All tests ({0})", [tests.length]) : t("All tests")}
							isActive={isOpen && activeTestPath === null}
							onSelect={() => selectTab(null)}
						/>
						<SortableTabs
							paths={testTabs}
							activePath={isOpen ? activeTestPath : null}
							getLabel={(testPath) => getTestTabLabel(testPath, tests, shownTestFile, validation)}
							renderIcon={(testPath, icon) => (
								<TestTabRunButton
									icon={icon}
									testPath={testPath}
									testFile={shownTestFile?.path === testPath ? shownTestFile : null}
									isTestFileInvalid={shownTestFile?.path === testPath && !validation.validation?.test}
									settings={runSettings}
									draft={draft}
									runQueue={runQueue}
									onStart={() => selectTabToRun(testPath)}
									onRunStarted={handleRunStarted}
								/>
							)}
							onSelect={selectTab}
							onClose={onCloseTab}
							onMove={onMoveTab}
						/>
					</TabBar>
					{(isOpen || isAnimating) && (
						<RunsColumnWidthContext.Provider value={runsColumnWidth}>
							<div className='min-h-0 flex-1 overflow-hidden'>
								{activeTestPath ? (
									activeTestFile ? (
										<TestWorkbench
											key={activeTestFile.path}
											testFile={activeTestFile}
											validation={validation}
											draft={draft}
											selectedRunId={selectedRunId}
											onSelectRun={onSelectRun}
											onOpenSuiteRun={openSuiteRun}
											runSettings={runSettings}
											runQueue={runQueue}
											onRunStarted={handleRunStarted}
										/>
									) : (
										<div className='flex h-full items-center justify-center'>
											<Spinner />
										</div>
									)
								) : (
									<TestSuitePanel
										draft={draft}
										runs={runs}
										runQueue={runQueue}
										selectedRunId={selectedRunId}
										selection={selection}
										onSelectRun={onSelectRun}
										onOpenTest={onOpenTest}
									/>
								)}
							</div>
						</RunsColumnWidthContext.Provider>
					)}
				</section>
			</ResizablePanel>
		</ResizablePanelGroup>
	);
}

/** Names a test tab after its test: as it is in the editor when shown, else as saved, else after its file. */
function getTestTabLabel(
	testPath: string,
	tests: TestDefinition[] | undefined,
	shownTestFile: { path: string } | null,
	validation: TestFileValidationState,
): string {
	const editedTestName = shownTestFile?.path === testPath ? validation.validation?.test?.name : undefined;
	const savedTestName = tests?.find((test) => toExplorerTestPath(test.path) === testPath)?.name;
	return editedTestName ?? savedTestName ?? getFileName(testPath) ?? testPath;
}

/**
 * Animates the panels while the drawer opens or closes, but not while the user drags the separator. The attribute is
 * set on the element right away so the transition applies to the very size change the library makes next.
 */
function useDrawerAnimation() {
	const groupElementRef = useRef<HTMLDivElement>(null);
	const timeoutRef = useRef<number | undefined>(undefined);
	const [isAnimating, setIsAnimating] = useState(false);

	const animate = useCallback(() => {
		groupElementRef.current?.setAttribute('data-animating', '');
		setIsAnimating(true);
		window.clearTimeout(timeoutRef.current);
		timeoutRef.current = window.setTimeout(() => {
			groupElementRef.current?.removeAttribute('data-animating');
			setIsAnimating(false);
		}, DRAWER_ANIMATION_MS);
	}, []);

	useEffect(() => () => window.clearTimeout(timeoutRef.current), []);

	return { groupElementRef, isAnimating, animate };
}
