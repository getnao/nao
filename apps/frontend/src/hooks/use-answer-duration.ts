import { useEffect, useState } from 'react';
import type { UIMessage } from '@nao/backend/chat';

/** Stored answers carry their timestamps; an answer streamed in this tab is timed from when it appeared to when it settled. */
export function useAnswerDurationMs(
	startedAt: number | undefined,
	finishedAt: number | undefined,
	isSettled: boolean,
): number | undefined {
	const [liveStartedAt] = useState(() => (isSettled ? undefined : Date.now()));
	const [liveFinishedAt, setLiveFinishedAt] = useState<number>();

	useEffect(() => {
		if (isSettled && liveStartedAt !== undefined) {
			setLiveFinishedAt(Date.now());
		}
	}, [isSettled, liveStartedAt]);

	return getAnswerDurationMs(startedAt, finishedAt) ?? getAnswerDurationMs(liveStartedAt, liveFinishedAt);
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
