import { useMemo, useRef } from 'react';
import { filterSupersededExecuteSqlParts } from '@nao/shared/execute-sql-parts';
import type { UIMessage, UIMessagePart } from '@nao/backend/chat';
import { areStructurallyEqual } from '@/lib/ai';

/**
 * Messages shown in the conversation: forked messages and superseded SQL parts are hidden.
 * Filtering and server refetches clone messages on every pass, so structurally identical previous
 * messages and parts are reused to keep memoized message blocks from re-rendering.
 */
export const useVisibleMessages = (messages: UIMessage[]): UIMessage[] => {
	const previousMessagesByIdRef = useRef(new Map<string, UIMessage>());

	return useMemo(() => {
		const visibleMessages = reuseUnchangedMessagesFromMap(
			previousMessagesByIdRef.current,
			filterSupersededExecuteSqlParts(messages.filter((m) => !m.isForked)),
		);
		previousMessagesByIdRef.current = new Map(visibleMessages.map((message) => [message.id, message]));
		return visibleMessages;
	}, [messages]);
};

/** Reuses unchanged message and part references across refetches so historical turns do not re-render. */
export function reuseUnchangedMessages(previousMessages: UIMessage[], nextMessages: UIMessage[]): UIMessage[] {
	if (previousMessages === nextMessages) {
		return previousMessages;
	}
	const previousById = new Map(previousMessages.map((message) => [message.id, message]));
	const reconciled = reuseUnchangedMessagesFromMap(previousById, nextMessages);
	if (
		reconciled.length === previousMessages.length &&
		reconciled.every((message, index) => message === previousMessages[index])
	) {
		return previousMessages;
	}
	return reconciled;
}

function reuseUnchangedMessagesFromMap(previousById: Map<string, UIMessage>, nextMessages: UIMessage[]): UIMessage[] {
	return nextMessages.map((message) => {
		const previous = previousById.get(message.id);
		return previous ? reconcileMessage(previous, message) : message;
	});
}

function reconcileMessage(previous: UIMessage, next: UIMessage): UIMessage {
	if (previous === next) {
		return previous;
	}
	const previousKeys = Object.keys(previous) as (keyof UIMessage)[];
	const nextKeys = Object.keys(next) as (keyof UIMessage)[];
	const hasSameNonPartFields =
		previousKeys.length === nextKeys.length &&
		previousKeys.every(
			(key) =>
				key === 'parts' ||
				(Object.prototype.hasOwnProperty.call(next, key) && areStructurallyEqual(previous[key], next[key])),
		);

	const { parts, allPartsUnchanged } = reconcileParts(previous.parts, next.parts);
	if (hasSameNonPartFields && allPartsUnchanged) {
		return previous;
	}
	if (parts !== next.parts) {
		return { ...next, parts };
	}
	return next;
}

function reconcileParts(
	previousParts: UIMessagePart[],
	nextParts: UIMessagePart[],
): { parts: UIMessagePart[]; allPartsUnchanged: boolean } {
	if (previousParts === nextParts) {
		return { parts: previousParts, allPartsUnchanged: true };
	}

	let reusedAny = false;
	let allMatched = previousParts.length === nextParts.length;
	const reconciled = nextParts.map((part, index) => {
		const previousPart = previousParts[index];
		if (previousPart === part) {
			return previousPart;
		}
		if (previousPart && areStructurallyEqual(previousPart, part)) {
			reusedAny = true;
			return previousPart;
		}
		allMatched = false;
		return part;
	});

	if (allMatched) {
		return { parts: previousParts, allPartsUnchanged: true };
	}
	return { parts: reusedAny ? reconciled : nextParts, allPartsUnchanged: false };
}
