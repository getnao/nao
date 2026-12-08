import { formatLocaleText } from '@/contexts/locale.provider';
import { isSameTestModel, testResultModel } from '@nao/backend/test-run';

import type {
	TestComparisonChange,
	TestHistoryRun,
	TestRunSummary,
	VariantOutcome,
} from '@/components/settings/test-run-types';
import { formatTestModel, isActiveRun } from '@/components/settings/test-run-types';

export type Tone = 'pass' | 'fail' | 'mixed' | 'pending' | 'neutral' | 'cancelled' | 'error';

/** 将测试运行列表和结果摘要中的动态英文状态转换为当前界面语言。 */
export function translateTestRunText(text: string, t: (text: string) => string): string {
	let match = text.match(/^Running (\d+)\/(\d+)$/);
	if (match) {
		return formatLocaleText(t, 'Running {0}/{1}', [match[1], match[2]]);
	}
	match = text.match(/^Run (.+)$/);
	if (match) {
		const status = `${match[1].charAt(0).toUpperCase()}${match[1].slice(1)}`;
		return formatLocaleText(t, 'Run {0}', [t(status)]);
	}
	match = text.match(/^queued #(\d+)$/);
	if (match) {
		return formatLocaleText(t, 'Queued #{0}', [match[1]]);
	}
	match = text.match(/^(\d+) tests$/);
	if (match) {
		return formatLocaleText(t, '{0} tests', [match[1]]);
	}
	match = text.match(/^(\d+) models$/);
	if (match) {
		return formatLocaleText(t, '{0} models', [match[1]]);
	}
	match = text.match(/^(\d+) efforts$/);
	if (match) {
		return formatLocaleText(t, '{0} efforts', [match[1]]);
	}
	match = text.match(/^(\d+)\/(\d+) models$/);
	if (match) {
		return formatLocaleText(t, '{0}/{1} models', [match[1], match[2]]);
	}
	match = text.match(/^(\d+)\/(\d+) efforts$/);
	if (match) {
		return formatLocaleText(t, '{0}/{1} efforts', [match[1], match[2]]);
	}
	match = text.match(/^best (.+)$/);
	if (match) {
		return formatLocaleText(t, 'best {0}', [match[1]]);
	}
	match = text.match(/^(\d+) of (\d+) answers checked$/);
	if (match) {
		return formatLocaleText(t, '{0} of {1} answers checked', [match[1], match[2]]);
	}
	match = text.match(/^New test, not on (.+)$/);
	if (match) {
		return formatLocaleText(t, 'New test, not on {0}', [match[1]]);
	}
	match = text.match(/^Test deleted by your changes$/);
	if (match) {
		return t(text);
	}
	match = text.match(/^Passed on (.+), fails with your changes$/);
	if (match) {
		return formatLocaleText(t, 'Passed on {0}, fails with your changes', [match[1]]);
	}
	match = text.match(/^Failed on (.+), passes with your changes$/);
	if (match) {
		return formatLocaleText(t, 'Failed on {0}, passes with your changes', [match[1]]);
	}
	match = text.match(/^(Passes|Fails) on (.+) and with your changes$/);
	if (match) {
		return formatLocaleText(t, '{0} on {1} and with your changes', [t(match[1]), match[2]]);
	}
	match = text.match(/^(\d+) of (\d+) tests pass on (.+), (\d+) of (\d+) with your changes$/);
	if (match) {
		return formatLocaleText(t, '{0} of {1} tests pass on {2}, {3} of {4} with your changes', match.slice(1));
	}
	match = text.match(/^(\d+) of (\d+) tests pass on (.+), (\d+) with your changes$/);
	if (match) {
		return formatLocaleText(t, '{0} of {1} tests pass on {2}, {3} with your changes', match.slice(1));
	}
	match = text.match(/^Passes on (\d+) of (\d+) models$/);
	if (match) {
		return formatLocaleText(t, 'Passes on {0} of {1} models', [match[1], match[2]]);
	}
	match = text.match(/^Passes on (\d+) of (\d+) efforts$/);
	if (match) {
		return formatLocaleText(t, 'Passes on {0} of {1} efforts', [match[1], match[2]]);
	}
	match = text.match(/^Passes on all (\d+) models$/);
	if (match) {
		return formatLocaleText(t, 'Passes on all {0} models', [match[1]]);
	}
	match = text.match(/^Fails on all (\d+) models$/);
	if (match) {
		return formatLocaleText(t, 'Fails on all {0} models', [match[1]]);
	}
	match = text.match(/^Best of (.+): (.+) passed (\d+) of (\d+) tests$/);
	if (match) {
		return formatLocaleText(t, 'Best of {0}: {1} passed {2} of {3} tests', [
			translateTestRunText(match[1], t),
			match[2],
			match[3],
			match[4],
		]);
	}
	match = text.match(/^Passed (\d+) of (\d+) times$/);
	if (match) {
		return formatLocaleText(t, 'Passed {0} of {1} times', [match[1], match[2]]);
	}
	match = text.match(/^(\d+) of (\d+) tests passed$/);
	if (match) {
		return formatLocaleText(t, '{0} of {1} tests passed', [match[1], match[2]]);
	}
	match = text.match(/^Starts after (\d+) other queued runs?$/);
	if (match) {
		return formatLocaleText(t, 'Starts after {0} other queued runs', [match[1]]);
	}
	match = text.match(/^Error: (.+)$/);
	if (match) {
		return formatLocaleText(t, 'Error: {0}', [match[1]]);
	}
	match = text.match(/^(.+) fails? some answers\.$/);
	if (match) {
		return formatLocaleText(t, '{0}: some answers failed.', [match[1]]);
	}
	return t(text);
}

interface RunVerdict {
	tone: Tone;
	title: string;
	detail: string | null;
}

/** How the user's changes moved a test: a short label for a row of a comparison, a title for the run verdict. */
export const COMPARISON_CHANGES: Record<TestComparisonChange, { tone: Tone; label: string; title: string }> = {
	regressed: { tone: 'fail', label: 'Regressed', title: 'Broken by your changes' },
	worsened: { tone: 'fail', label: 'Less reliable', title: 'Less reliable with your changes' },
	fixed: { tone: 'pass', label: 'Fixed', title: 'Fixed by your changes' },
	improved: { tone: 'pass', label: 'More reliable', title: 'More reliable with your changes' },
	new: { tone: 'neutral', label: 'New', title: 'New test, only run with your changes' },
	removed: { tone: 'neutral', label: 'Removed', title: 'Deleted by your changes, only run on the main branch' },
	unchanged: { tone: 'neutral', label: 'No change', title: 'Same results on both' },
	pending: { tone: 'neutral', label: 'Incomplete', title: 'Incomplete' },
};

/** The only side a test the changes add or delete runs on. */
const ONE_SIDED_VARIANTS = { new: 'draft', removed: 'production' } as const;

/**
 * What a run says about the test, in a few words, from the attempts recorded so far. A comparison says nothing more,
 * as the outcome of each side shows next to it.
 */
export function describeRun(run: TestHistoryRun): RunVerdict {
	const expectedAttempts = run.attemptsPerVariant * run.variantCount;
	if (isActiveRun(run)) {
		return { tone: 'pending', title: `Running ${run.results.length}/${expectedAttempts}`, detail: null };
	}
	if (run.status !== 'completed') {
		return { tone: 'neutral', title: `Run ${run.status}`, detail: run.errorMessage };
	}
	if (run.comparison) {
		return describeComparison(run.comparison);
	}
	if (run.models.length > 1) {
		return describeModels(run);
	}
	return describeAttempts(run);
}

/** Attempts not recorded yet are still pending while the run is active, and left unfinished once it stopped. */
export function variantTone(run: Pick<TestRunSummary, 'status'>, outcome: VariantOutcome | undefined): Tone {
	if (!outcome || outcome.totalAttempts === 0) {
		return isActiveRun(run) ? 'pending' : 'neutral';
	}
	return outcomeTone(outcome.passedAttempts, outcome.totalAttempts);
}

export function outcomeTone(passed: number, total: number): Tone {
	if (total === 0) {
		return 'pending';
	}
	return passed === total ? 'pass' : passed === 0 ? 'fail' : 'mixed';
}

function describeAttempts(run: TestHistoryRun): RunVerdict {
	const passed = run.results.filter((result) => result.passed).length;
	const total = run.results.length;
	if (total === 0) {
		return { tone: 'neutral', title: 'No result', detail: 'The run recorded no answer for this test.' };
	}
	if (passed === total) {
		return { tone: 'pass', title: 'Passed', detail: null };
	}
	if (passed === 0) {
		const failure = run.results.find((result) => !result.passed);
		return { tone: 'fail', title: 'Failed', detail: failure?.errorMessage ?? failure?.message ?? null };
	}
	return { tone: 'mixed', title: 'Flaky', detail: `${passed} of ${total} answers pass.` };
}

/** What a run of several models says about the test: on which models every attempt passed. */
function describeModels(run: TestHistoryRun): RunVerdict {
	const outcomes = run.models.map((model) => {
		const results = run.results.filter((result) => isSameTestModel(testResultModel(result), model));
		return { model, passed: results.filter((result) => result.passed).length, total: results.length };
	});
	const passingCount = outcomes.filter((outcome) => outcome.total > 0 && outcome.passed === outcome.total).length;
	const failing = outcomes
		.filter((outcome) => outcome.passed < outcome.total)
		.map((outcome) => formatTestModel(outcome.model));
	if (passingCount === outcomes.length) {
		return { tone: 'pass', title: `Passes on all ${outcomes.length} models`, detail: null };
	}
	if (passingCount === 0 && outcomes.every((outcome) => outcome.passed === 0)) {
		return { tone: 'fail', title: `Fails on all ${outcomes.length} models`, detail: null };
	}
	return {
		tone: 'mixed',
		title: `Passes on ${passingCount} of ${outcomes.length} models`,
		detail: `${failing.join(', ')} ${failing.length === 1 ? 'fails' : 'fail'} some answers.`,
	};
}

function describeComparison(comparison: NonNullable<TestHistoryRun['comparison']>): RunVerdict {
	if (comparison.change === 'unchanged') {
		return describeUnchanged(outcomeTone(comparison.draft.passedAttempts, comparison.draft.totalAttempts));
	}
	if (comparison.change === 'new' || comparison.change === 'removed') {
		const outcome = comparison[ONE_SIDED_VARIANTS[comparison.change]];
		const tone = outcomeTone(outcome.passedAttempts, outcome.totalAttempts);
		return { tone, title: COMPARISON_CHANGES[comparison.change].title, detail: null };
	}
	const { tone, title } = COMPARISON_CHANGES[comparison.change];
	return { tone, title, detail: null };
}

function describeUnchanged(tone: Tone): RunVerdict {
	const titles: Partial<Record<Tone, string>> = { pass: 'Passes on both', fail: 'Fails on both' };
	return { tone, title: titles[tone] ?? COMPARISON_CHANGES.unchanged.title, detail: null };
}
