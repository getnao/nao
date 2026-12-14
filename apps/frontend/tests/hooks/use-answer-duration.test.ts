// @vitest-environment jsdom

import { act, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

import { useWorkDurationMs } from '@/hooks/use-answer-duration';

const STARTED_AT = 1_000_000;

describe('useWorkDurationMs', () => {
	beforeEach(() => {
		vi.useFakeTimers();
		vi.setSystemTime(STARTED_AT);
	});

	afterEach(() => {
		vi.useRealTimers();
	});

	it('ticks while the work runs and stops when it settles, before the answer is done', () => {
		const { result, rerender } = renderHook(
			({ isWorking }) => useWorkDurationMs(STARTED_AT, isWorking, undefined),
			{ initialProps: { isWorking: true } },
		);

		act(() => vi.advanceTimersByTime(6_000));
		expect(result.current).toBe(6_000);

		act(() => vi.advanceTimersByTime(3_000));
		rerender({ isWorking: false });
		act(() => vi.advanceTimersByTime(5_000));
		expect(result.current).toBe(9_000);
	});

	it('starts ticking when work shown while idle runs again, such as a fold above a chart', () => {
		const { result, rerender } = renderHook(
			({ isWorking }) => useWorkDurationMs(STARTED_AT, isWorking, undefined),
			{ initialProps: { isWorking: false } },
		);

		rerender({ isWorking: true });
		act(() => vi.advanceTimersByTime(4_000));
		expect(result.current).toBe(4_000);
	});

	it("takes the whole answer's duration for work already done when it appears", () => {
		const { result } = renderHook(() => useWorkDurationMs(STARTED_AT, false, 12_000));

		expect(result.current).toBe(12_000);
	});
});
