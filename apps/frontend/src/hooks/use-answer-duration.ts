import { useEffect, useState } from 'react';
import type { UIMessage } from '@nao/backend/chat';

/** Stored answers carry their timestamps; an answer streamed in this tab is timed from when it appeared to when it settled. */
export function useAnswerTiming(
	startedAt: number | undefined,
	finishedAt: number | undefined,
	isSettled: boolean,
): { startedAt?: number; durationMs?: number } {
	const [liveStartedAt] = useState(() => (isSettled ? undefined : Date.now()));
	const [liveFinishedAt, setLiveFinishedAt] = useState<number>();

	useEffect(() => {
		if (isSettled && liveStartedAt !== undefined) {
			setLiveFinishedAt(Date.now());
		}
	}, [isSettled, liveStartedAt]);

	return {
		startedAt: startedAt ?? liveStartedAt,
		durationMs: getAnswerDurationMs(startedAt, finishedAt) ?? getAnswerDurationMs(liveStartedAt, liveFinishedAt),
	};
}

/**
 * Times the work from the start of the answer, ticking while it runs and stopping when it settles, so
 * "Working for 6s" turns into "Worked for 9s" even while the answer is still being written.
 * Work that has not run since it appeared, such as a stored answer, takes the whole answer's duration.
 */
export function useWorkDurationMs(
	startedAt: number | undefined,
	isWorking: boolean,
	answerDurationMs: number | undefined,
): number | undefined {
	const [hasWorkedHere, setHasWorkedHere] = useState(isWorking);
	const now = useTickingNow(isWorking);
	if (isWorking && !hasWorkedHere) {
		setHasWorkedHere(true);
	}

	if (!hasWorkedHere) {
		return answerDurationMs;
	}
	return startedAt === undefined ? undefined : Math.max(0, now - startedAt);
}

export function getAnswerDurationMs(startedAt: number | undefined, finishedAt: number | undefined): number | undefined {
	return startedAt !== undefined && finishedAt !== undefined && finishedAt >= startedAt
		? finishedAt - startedAt
		: undefined;
}

/** Forked messages are copies stamped at fork time, so their timestamps say nothing about how long the answer took. */
export function getOriginalTimestamp(message: UIMessage): number | undefined {
	return message.isForked ? undefined : message.createdAt;
}

/** The current time, refreshed every second while ticking and once more when it stops. */
function useTickingNow(isTicking: boolean): number {
	const [now, setNow] = useState(() => Date.now());

	useEffect(() => {
		if (!isTicking) {
			return;
		}
		setNow(Date.now());
		const timer = setInterval(() => setNow(Date.now()), 1_000);
		return () => {
			clearInterval(timer);
			setNow(Date.now());
		};
	}, [isTicking]);

	return now;
}
