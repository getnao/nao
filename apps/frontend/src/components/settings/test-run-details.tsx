import { useLocale } from '@/contexts/locale.provider';
import { LocalizedText } from '@/contexts/locale.provider';
import { isSameTestModel, testResultModel } from '@nao/backend/test-run';
import { History, ListTree } from 'lucide-react';
import { useState } from 'react';

import type { TestModel } from '@nao/backend/test-run';

import type { ShownAttempt } from '@/components/settings/test-attempt-details';
import type { RunBranches } from '@/components/settings/test-run-labels';
import type { ContextVariant, TestHistoryRun } from '@/components/settings/test-run-types';
import type { Tone } from '@/components/settings/test-run-verdict';
import { TestAttemptDetails } from '@/components/settings/test-attempt-details';
import { PanelHeader } from '@/components/settings/test-drawer-layout';
import { AttemptDots, ModelName } from '@/components/settings/test-model-labels';
import { BranchName, ToneIcon } from '@/components/settings/test-run-labels';
import {
	average,
	formatCount,
	formatDuration,
	formatUnitCost,
	isActiveRun,
	onEnterOrSpace,
	testModelKey,
} from '@/components/settings/test-run-types';
import { describeRun, translateTestRunText, variantTone } from '@/components/settings/test-run-verdict';
import { Empty } from '@/components/ui/empty';
import { cn } from '@/lib/utils';

/** The run header sits right above the model table and tabs, so a full border would cut the view in two. */
const LIGHT_HEADER_BORDER_CLASS = 'border-border/50';

export function RunDetails({
	run,
	isOutdated,
	branches,
	onOpenSuiteRun,
}: {
	run: TestHistoryRun;
	/** The run tested an older version of the test shown. */
	isOutdated: boolean;
	branches: RunBranches;
	onOpenSuiteRun: (runId: string) => void;
}) {
	const hasSeveralModels = run.models.length > 1;
	const [selectedModel, setSelectedModel] = useState<TestModel>(() => pickModelToShow(run));
	const [selectedAttempt, setSelectedAttempt] = useState<number | null>(null);
	const attempts = listShownAttempts(run, hasSeveralModels ? selectedModel : null);
	const shownAttempt =
		attempts.find((attempt) => attempt.attempt === selectedAttempt) ??
		attempts.find(isFailingAttempt) ??
		attempts.at(0);

	return (
		<div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
			<RunHeader run={run} branches={branches} onOpenSuiteRun={onOpenSuiteRun} />
			{hasSeveralModels && (
				<TestModelStrip
					run={run}
					branches={branches}
					selectedModel={selectedModel}
					onSelect={(model) => {
						setSelectedModel(model);
						setSelectedAttempt(null);
					}}
				/>
			)}
			{(attempts.length > 1 || isOutdated) && (
				<div className='flex shrink-0 flex-wrap items-center gap-2 border-b px-3 py-2 text-xs'>
					{attempts.length > 1 && (
						<AttemptPicker
							run={run}
							attempts={attempts}
							selectedAttempt={shownAttempt?.attempt}
							onSelect={setSelectedAttempt}
						/>
					)}
					{isOutdated && (
						<span className='flex items-center gap-1 text-muted-foreground'>
							<History className='size-3' />
							<LocalizedText text={"Ran an older version of this test "} /></span>
					)}
				</div>
			)}
			{shownAttempt ? (
				<TestAttemptDetails
					key={`${shownAttempt.attempt}-${testModelKey(selectedModel)}`}
					shownAttempt={shownAttempt}
					branches={branches}
				/>
			) : (
				<Empty className='flex-1'>
					{isActiveRun(run) ? <LocalizedText text={"Waiting for the first answer…"} /> : <LocalizedText text={"No answer recorded."} />}
				</Empty>
			)}
		</div>
	);
}

function RunHeader({
	run,
	branches,
	onOpenSuiteRun,
}: {
	run: TestHistoryRun;
	branches: RunBranches;
	onOpenSuiteRun: (runId: string) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const verdict = describeRun(run);
	const translateVerdict = (text: string) => translateTestRunText(text, translateSettingsText);
	const runTestCount = run.selection?.length ?? 0;
	return (
		<PanelHeader className={cn('gap-2 text-xs', LIGHT_HEADER_BORDER_CLASS)}>
			<ToneIcon tone={verdict.tone} />
			<p className='min-w-0 flex-1 truncate' title={verdict.detail ? translateVerdict(verdict.detail) : undefined}>
				<span className='font-medium text-foreground'>{translateVerdict(verdict.title)}</span>
				{verdict.detail && <span> — {translateVerdict(verdict.detail)}</span>}
			</p>
			{run.trigger === 'comparison' && (
				<span className='flex shrink-0 items-center gap-1.5'>
					<VariantPill run={run} variant='production' branch={branches.main} />
					<span className='text-muted-foreground'>→</span>
					<VariantPill run={run} variant='draft' branch={branches.changes} />
				</span>
			)}
			{runTestCount > 1 && (
				<button
					type='button'
					onClick={() => onOpenSuiteRun(run.id)}
					title={translateSettingsText("Open this run with all its tests")}
					className='flex shrink-0 cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 text-[11px] text-muted-foreground transition-colors hover:bg-accent hover:text-foreground'
				>
					<ListTree className='size-3' />
					<LocalizedText text={"All "} />{runTestCount} <LocalizedText text={"tests of the run "} /></button>
			)}
		</PanelHeader>
	);
}

function VariantPill({ run, variant, branch }: { run: TestHistoryRun; variant: ContextVariant; branch: string }) {
	const outcome = run.comparison?.[variant];
	return (
		<span className='inline-flex items-center gap-1 rounded-full border py-px pr-2 pl-1 text-[11px]'>
			<ToneIcon tone={variantTone(run, outcome)} />
			<BranchName name={branch} />
			{outcome && outcome.totalAttempts > 1 && (
				<span className='text-muted-foreground tabular-nums'>
					{outcome.passedAttempts}/{outcome.totalAttempts}
				</span>
			)}
		</span>
	);
}

function AttemptPicker({
	run,
	attempts,
	selectedAttempt,
	onSelect,
}: {
	run: TestHistoryRun;
	attempts: ShownAttempt[];
	selectedAttempt: number | undefined;
	onSelect: (attempt: number) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	return (
		<div role='radiogroup' aria-label={translateSettingsText("Answer")} className='flex flex-wrap items-center gap-1'>
			{attempts.map((attempt) => (
				<button
					key={attempt.attempt}
					type='button'
					role='radio'
					aria-checked={attempt.attempt === selectedAttempt}
					onClick={() => onSelect(attempt.attempt)}
					className={cn(
						'flex cursor-pointer items-center gap-1 rounded-md border px-1.5 py-0.5 transition-colors',
						attempt.attempt === selectedAttempt
							? 'border-primary/40 bg-accent text-foreground'
							: 'text-muted-foreground hover:text-foreground',
					)}
				>
					<ToneIcon tone={attemptTone(run, attempt)} />
					<LocalizedText text={"Answer "} />{attempt.attempt}
				</button>
			))}
		</div>
	);
}

/** The models of a run on this test, with their attempts and metrics, to pick the one whose attempts show below. */
function TestModelStrip({
	run,
	branches,
	selectedModel,
	onSelect,
}: {
	run: TestHistoryRun;
	branches: RunBranches;
	selectedModel: TestModel;
	onSelect: (model: TestModel) => void;
}) {
	const { t: translateSettingsText } = useLocale();
	const isComparison = run.trigger === 'comparison';
	return (
		<div className='max-h-[45%] shrink-0 overflow-y-auto border-b' role='radiogroup' aria-label={translateSettingsText("Model")}>
			<table className='w-full text-xs'>
				<thead className='sticky top-0 z-10 bg-background shadow-[0_1px_0_var(--border)]'>
					<tr className='text-left text-[11px] text-muted-foreground'>
						<th className='px-3 py-1 font-medium'><LocalizedText text={"Model"} /></th>
						{isComparison ? (
							<>
								<th className='px-3 py-1 font-medium'>
									<BranchName name={branches.main} />
								</th>
								<th className='px-3 py-1 font-medium'>
									<BranchName name={branches.changes} />
								</th>
							</>
						) : (
							<th className='px-3 py-1 font-medium'><LocalizedText text={"Answers"} /></th>
						)}
						<th className='px-3 py-1 text-right font-medium'><LocalizedText text={"$ / question"} /></th>
						<th className='px-3 py-1 text-right font-medium'><LocalizedText text={"Tool calls"} /></th>
						<th className='px-3 py-1 text-right font-medium'><LocalizedText text={"Time"} /></th>
					</tr>
				</thead>
				<tbody>
					{run.models.map((model) => {
						const modelResults = run.results.filter((result) =>
							isSameTestModel(testResultModel(result), model),
						);
						const measuredResults = isComparison
							? modelResults.filter((result) => result.contextVariant === 'draft')
							: modelResults;
						const isSelected = isSameTestModel(model, selectedModel);
						return (
							<tr
								key={testModelKey(model)}
								role='radio'
								aria-checked={isSelected}
								tabIndex={0}
								onClick={() => onSelect(model)}
								onKeyDown={onEnterOrSpace(() => onSelect(model))}
								className={cn(
									'cursor-pointer border-b transition-colors last:border-b-0 hover:bg-accent/50',
									isSelected && 'bg-accent',
								)}
							>
								<td className='px-3 py-1'>
									<ModelName models={run.models} model={model} isBold={isSelected} />
								</td>
								{isComparison ? (
									(['production', 'draft'] as const).map((variant) => (
										<td key={variant} className='px-3 py-1'>
											<AttemptDots
												results={modelResults.filter(
													(result) => result.contextVariant === variant,
												)}
												expected={run.attempts}
											/>
										</td>
									))
								) : (
									<td className='px-3 py-1'>
										<AttemptDots results={modelResults} expected={run.attempts} />
									</td>
								)}
								<td className='px-3 py-1 text-right tabular-nums'>
									{formatUnitCost(average(measuredResults.map((result) => result.totalCost)))}
								</td>
								<td className='px-3 py-1 text-right tabular-nums'>
									{formatCount(average(measuredResults.map((result) => result.toolCallCount)))}
								</td>
								<td className='px-3 py-1 text-right tabular-nums'>
									{formatDuration(average(measuredResults.map((result) => result.durationMs)))}
								</td>
							</tr>
						);
					})}
				</tbody>
			</table>
		</div>
	);
}

/** The attempts of the model shown, each paired with the same attempt on the main branch in a comparison. */
function listShownAttempts(run: TestHistoryRun, model: TestModel | null): ShownAttempt[] {
	const results = model
		? run.results.filter((result) => isSameTestModel(testResultModel(result), model))
		: run.results;
	if (run.trigger !== 'comparison') {
		return results.map((result) => ({ kind: 'single', attempt: result.attempt, result }));
	}
	const attemptNumbers = [...new Set(results.map((result) => result.attempt))].sort((left, right) => left - right);
	const findResult = (variant: ContextVariant, attempt: number) =>
		results.find((result) => result.contextVariant === variant && result.attempt === attempt) ?? null;
	return attemptNumbers.map((attempt) => ({
		kind: 'comparison',
		attempt,
		production: findResult('production', attempt),
		draft: findResult('draft', attempt),
	}));
}

/** Shows first an attempt that failed, or in a comparison one the changes failed or moved, as that is the one to look into. */
function isFailingAttempt(attempt: ShownAttempt): boolean {
	if (attempt.kind === 'single') {
		return !attempt.result.passed;
	}
	if (!attempt.draft || !attempt.production) {
		return attempt.draft?.passed === false;
	}
	return !attempt.draft.passed || attempt.draft.passed !== attempt.production.passed;
}

function attemptTone(run: TestHistoryRun, attempt: ShownAttempt): Tone {
	const result = attempt.kind === 'single' ? attempt.result : attempt.draft;
	if (!result) {
		return isActiveRun(run) ? 'pending' : 'neutral';
	}
	return result.passed ? 'pass' : 'fail';
}

/** Shows first a model with a failed attempt, as that is the one to look into. */
function pickModelToShow(run: TestHistoryRun): TestModel {
	const failed = run.results.find((result) => !result.passed);
	return failed ? testResultModel(failed) : run.models[0];
}
