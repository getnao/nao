import type {
	TestAssertion,
	TestCheckResult,
	TestComparisonTolerances,
	TestToolCall,
	TestVerdict,
} from '../types/test-run';
import { compareTestData } from './test-data-comparison';

export interface TestVerification {
	data: Record<string, unknown>[] | null;
	expectedData: Record<string, unknown>[];
	expectedColumns: string[];
	error: string | null;
}

/**
 * Decides whether a test run passed: assertions on the agent's tool calls must hold, and when
 * the test has reference SQL, the agent's data must match the expected data.
 */
export function evaluateTestVerdict(input: {
	assertions: TestAssertion[];
	toolCalls: TestToolCall[];
	hasReferenceSql: boolean;
	dataCheckId?: string | null;
	verification: TestVerification | null;
	tolerances?: TestComparisonTolerances;
}): TestVerdict {
	const assertionResults = input.assertions.map((assertion) => evaluateTestAssertion(assertion, input.toolCalls));
	const assertionsVerdict = combineAssertionResults(assertionResults);
	const checks: TestCheckResult[] = assertionResults.map((result, index) => ({
		type: 'tool',
		...(input.assertions[index].id && { id: input.assertions[index].id }),
		...result,
	}));

	if (input.verification) {
		const dataVerdict = compareTestData(
			{
				actual: input.verification.data,
				expected: input.verification.expectedData,
				expectedColumns: input.verification.expectedColumns,
				error: input.verification.error,
			},
			input.tolerances,
		);
		checks.unshift({
			type: 'data',
			...(input.dataCheckId && { id: input.dataCheckId }),
			passed: dataVerdict.passed,
			message: dataVerdict.message,
			decidedBy: dataVerdict.decidedBy ?? 'strict',
		});
		const passed = assertionsVerdict.passed && dataVerdict.passed;
		return {
			passed,
			strictPassed: passed,
			message: combineCheckMessages(assertionsVerdict.message, dataVerdict.message),
			comparison: dataVerdict.comparison,
			decidedBy: dataVerdict.decidedBy,
			checks,
			judgeCost: null,
		};
	}

	if (input.assertions.length > 0 && !input.hasReferenceSql) {
		return { ...assertionsVerdict, strictPassed: assertionsVerdict.passed, checks, judgeCost: null };
	}

	if (input.assertions.length > 0) {
		return {
			passed: false,
			strictPassed: false,
			message: combineCheckMessages(assertionsVerdict.message, 'no verification data'),
			comparison: null,
			decidedBy: 'hard_failure',
			checks: [
				{
					type: 'data',
					...(input.dataCheckId && { id: input.dataCheckId }),
					passed: false,
					message: 'no verification data',
					decidedBy: 'hard_failure',
				},
				...checks,
			],
			judgeCost: null,
		};
	}

	return {
		passed: true,
		strictPassed: true,
		message: 'no verification',
		comparison: null,
		checks: [],
		judgeCost: null,
	};
}

export function evaluateAssertions(assertions: TestAssertion[], toolCalls: TestToolCall[]): TestVerdict {
	const results = assertions.map((assertion) => evaluateTestAssertion(assertion, toolCalls));
	return combineAssertionResults(results);
}

function combineAssertionResults(
	results: Pick<TestVerdict, 'passed' | 'message'>[],
): Pick<TestVerdict, 'passed' | 'message' | 'comparison'> {
	return {
		passed: results.every((result) => result.passed),
		message: results.map((result) => result.message).join('; '),
		comparison: null,
	};
}

function evaluateTestAssertion(
	assertion: TestAssertion,
	toolCalls: TestToolCall[],
): Pick<TestVerdict, 'passed' | 'message'> {
	const { tool, args, match, min_count: minCount } = assertion;
	const matchCount = toolCalls.filter(
		(call) => call.toolName === tool && (args === undefined || isArgsSubset(args, call.args ?? {}, match)),
	).length;

	if (matchCount >= minCount) {
		return { passed: true, message: describeMatchedAssertion(assertion, matchCount) };
	}

	if (args !== undefined) {
		const sameToolCount = toolCalls.filter((call) => call.toolName === tool).length;
		const expectedArgs = match === 'subset' ? `${JSON.stringify(args)} (subset)` : JSON.stringify(args);
		return {
			passed: false,
			message: sameToolCount
				? `missing tool_call: ${tool} with args ${expectedArgs} (found ${matchCount} matching, need >= ${minCount}; ${sameToolCount} total)`
				: `missing tool_call: ${tool} with args ${expectedArgs}`,
		};
	}

	return {
		passed: false,
		message:
			minCount > 1
				? `missing tool_call: ${tool} (found ${matchCount}, need >= ${minCount})`
				: `missing tool_call: ${tool}`,
	};
}

function describeMatchedAssertion(
	{ tool, args, match, min_count: minCount }: TestAssertion,
	matchCount: number,
): string {
	if (minCount === 1 && args === undefined) {
		return `tool_call: ${tool}`;
	}
	const details = [`x${matchCount}`];
	if (minCount > 1) {
		details.push(`min ${minCount}`);
	}
	if (args !== undefined) {
		details.push(match === 'subset' ? 'args matched as a subset' : 'args matched');
	}
	return `tool_call: ${tool} (${details.join(', ')})`;
}

/**
 * Expected values must appear in the actual args: objects match recursively, everything else by equality.
 * With `subset`, a list matches a list holding each of its items, in any order.
 */
function isArgsSubset(expected: unknown, actual: unknown, match: TestAssertion['match']): boolean {
	if (isPlainObject(expected)) {
		return (
			isPlainObject(actual) &&
			Object.entries(expected).every(([key, value]) => key in actual && isArgsSubset(value, actual[key], match))
		);
	}
	if (match === 'subset' && Array.isArray(expected)) {
		return (
			Array.isArray(actual) &&
			expected.every((item) => actual.some((candidate) => isArgsSubset(item, candidate, match)))
		);
	}
	return isDeepEqual(expected, actual);
}

function isDeepEqual(left: unknown, right: unknown): boolean {
	if (Array.isArray(left) || Array.isArray(right)) {
		return (
			Array.isArray(left) &&
			Array.isArray(right) &&
			left.length === right.length &&
			left.every((item, index) => isDeepEqual(item, right[index]))
		);
	}
	if (isPlainObject(left) || isPlainObject(right)) {
		return (
			isPlainObject(left) &&
			isPlainObject(right) &&
			Object.keys(left).length === Object.keys(right).length &&
			Object.entries(left).every(([key, value]) => key in right && isDeepEqual(value, right[key]))
		);
	}
	return left === right;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
	return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function combineCheckMessages(...parts: string[]): string {
	return parts.filter(Boolean).join('; ');
}
