import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { TRPCClientError } from '@trpc/client';
import { randomUUID } from '@nao/shared/utils';

import { useSession } from '@/lib/auth-client';
import { useMcpAppHost, useMcpAppViewer } from '@/lib/mcp-app-session';
import { trpc } from '@/main';

const EDIT_STATE_POLL_MS = 5_000;
const LOCK_RENEW_MS = 20_000;
const EDIT_IDLE_MS = 10 * 60_000;
const UPDATE_NOTICE_MS = 6_000;
const STORY_ROUTERS = new Set(['story', 'storyShare', 'standaloneCustomStory']);
const EDIT_STATE_PROCEDURE = 'getEditState';
const USER_ACTIVITY_EVENTS = ['keydown', 'pointerdown', 'wheel'] as const;
const LOCK_REFUSAL_CODES = new Set(['CONFLICT', 'FORBIDDEN']);

/** Tells this browser tab apart from the other tabs of the same person. */
const EDIT_SESSION_ID = randomUUID();

let pendingLockRequest: Promise<void> | null = null;

export interface StoryQueryTarget {
	storyId: string;
	chatId?: string;
	storySlug?: string;
}

export interface StoryEditPresence {
	otherEditorName: string | null;
	ownEdit: 'thisChat' | 'otherChat' | 'otherTab' | null;
	isLockedByOthers: boolean;
	/** False while someone else holds the lock, or once the server refuses this person the right to edit. */
	canEdit: boolean;
	/** Whether charts, tables and maps can be edited: saved here, or in a conversation sent to it to save. */
	canEditBlocks: boolean;
	updatedByName: string | null;
}

/**
 * Keeps the story in sync with the people editing it: holds the edit lock while `isEditing`,
 * tells who else is editing, and reloads the content when someone else saves a version.
 * The lock is let go after a long idle spell so a forgotten tab never blocks everyone.
 */
export function useStoryEditSession({
	target,
	isEditing,
	conversationChatId = null,
}: {
	target: StoryQueryTarget | null;
	isEditing: boolean;
	conversationChatId?: string | null;
}): StoryEditPresence {
	const storyId = target?.storyId ?? null;
	const editState = useQuery({
		...trpc.story.getEditState.queryOptions({ storyId: storyId ?? '', sessionId: EDIT_SESSION_ID }),
		enabled: storyId !== null,
		refetchInterval: EDIT_STATE_POLL_MS,
		refetchIntervalInBackground: false,
	});
	const refetchEditState = editState.refetch;
	const isLockAvailable = editState.data !== undefined && (editState.data.lock?.isMine ?? true);
	const isInConversation = !!useMcpAppViewer();
	const canAskConversation = useMcpAppHost()?.canAsk === true;
	const heldLock = useHeldEditLock(storyId, isEditing && !isInConversation, isLockAvailable, () => {
		void refetchEditState();
	});
	const updatedByName = useReloadOnNewVersion(target, editState.data, isEditing);

	const lock = editState.data?.lock ?? null;
	const isLockedByOthers = lock !== null && !lock.isMine;
	const canEdit = !isInConversation && !isLockedByOthers && !heldLock.isRefused && !heldLock.isForbidden;
	return {
		otherEditorName: isLockedByOthers && !lock.isYou ? lock.holderName : null,
		ownEdit: isLockedByOthers && lock.isYou ? describeOwnEdit(lock, conversationChatId) : null,
		isLockedByOthers,
		canEdit,
		canEditBlocks: canEdit || (isInConversation && canAskConversation && !isLockedByOthers),
		updatedByName,
	};
}

function describeOwnEdit(
	lock: { byAgent: boolean; agentChatId: string | null },
	conversationChatId: string | null,
): StoryEditPresence['ownEdit'] {
	if (!lock.byAgent) {
		return 'otherTab';
	}
	return conversationChatId !== null && lock.agentChatId === conversationChatId ? 'thisChat' : 'otherChat';
}

/**
 * Holds the lock while editing. A refused edit waits for the other holder to let go, then asks again:
 * it stays refused until the lock is granted, so two people never edit at once.
 */
function useHeldEditLock(
	storyId: string | null,
	isEditing: boolean,
	isLockAvailable: boolean,
	onRefused: () => void,
): { isRefused: boolean; isForbidden: boolean } {
	const [refusedStoryId, setRefusedStoryId] = useState<string | null>(null);
	const [forbiddenStoryId, setForbiddenStoryId] = useState<string | null>(null);
	const isRefused = storyId !== null && refusedStoryId === storyId;
	const isForbidden = storyId !== null && forbiddenStoryId === storyId;
	const isWaitingForLock = isRefused && (isForbidden || !isLockAvailable);
	const lastActivityRef = useLastUserActivity();
	const acquire = useMutation(
		trpc.story.acquireEditLock.mutationOptions({
			onSuccess: (_result, variables) => {
				setRefusedStoryId((refused) => (refused === variables.storyId ? null : refused));
			},
			onError: (error, variables) => {
				if (isLockRefusal(error)) {
					setRefusedStoryId(variables.storyId);
				}
				if (isEditForbiddenError(error)) {
					setForbiddenStoryId(variables.storyId);
				}
				onRefused();
			},
		}),
	);
	const release = useMutation(trpc.story.releaseEditLock.mutationOptions());
	const acquireRef = useRef(acquire.mutateAsync);
	const releaseRef = useRef(release.mutateAsync);
	acquireRef.current = acquire.mutateAsync;
	releaseRef.current = release.mutateAsync;

	useEffect(() => {
		if (!isEditing) {
			setRefusedStoryId(null);
			setForbiddenStoryId(null);
		}
	}, [isEditing]);

	useEffect(() => {
		if (!storyId || !isEditing || isWaitingForLock) {
			return;
		}
		const lockInput = { storyId, sessionId: EDIT_SESSION_ID };
		sendLockRequestInOrder(() => acquireRef.current(lockInput));
		const renewal = window.setInterval(() => {
			if (Date.now() - lastActivityRef.current < EDIT_IDLE_MS) {
				sendLockRequestInOrder(() => acquireRef.current(lockInput));
			}
		}, LOCK_RENEW_MS);
		return () => {
			window.clearInterval(renewal);
			sendLockRequestInOrder(() => releaseRef.current(lockInput));
		};
	}, [storyId, isEditing, isWaitingForLock, lastActivityRef]);

	return { isRefused, isForbidden };
}

function sendLockRequestInOrder(request: () => Promise<unknown>): void {
	const send = () => Promise.resolve(request()).then(ignore, ignore);
	const next = pendingLockRequest ? pendingLockRequest.then(send) : send();
	pendingLockRequest = next;
	void next.finally(() => {
		if (pendingLockRequest === next) {
			pendingLockRequest = null;
		}
	});
}

function ignore(): void {}

function useLastUserActivity() {
	const lastActivityRef = useRef(Date.now());
	useEffect(() => {
		const markActive = () => {
			lastActivityRef.current = Date.now();
		};
		for (const eventName of USER_ACTIVITY_EVENTS) {
			window.addEventListener(eventName, markActive, { passive: true });
		}
		return () => {
			for (const eventName of USER_ACTIVITY_EVENTS) {
				window.removeEventListener(eventName, markActive);
			}
		};
	}, []);
	return lastActivityRef;
}

function useReloadOnNewVersion(
	target: StoryQueryTarget | null,
	editState: { latestVersion: number | null; latestAuthorName: string | null } | undefined,
	isEditing: boolean,
): string | null {
	const queryClient = useQueryClient();
	const { data: session } = useSession();
	const seenVersionRef = useRef<number | null>(null);
	const [updatedByName, setUpdatedByName] = useState<string | null>(null);
	const latestVersion = editState?.latestVersion ?? null;
	const latestAuthorName = editState?.latestAuthorName ?? null;
	const viewerName = session?.user.name ?? null;

	useEffect(() => {
		if (latestVersion === null) {
			return;
		}
		const seenVersion = seenVersionRef.current;
		if (seenVersion === null) {
			seenVersionRef.current = latestVersion;
			return;
		}
		if (!target || isEditing || latestVersion <= seenVersion) {
			return;
		}
		seenVersionRef.current = latestVersion;
		void queryClient.invalidateQueries({ predicate: (query) => isStoryContentQueryKey(query.queryKey, target) });
		if (latestAuthorName && latestAuthorName !== viewerName) {
			setUpdatedByName(latestAuthorName);
		}
	}, [isEditing, latestAuthorName, latestVersion, queryClient, target, viewerName]);

	useEffect(() => {
		if (!updatedByName) {
			return;
		}
		const timeout = window.setTimeout(() => {
			setUpdatedByName(null);
		}, UPDATE_NOTICE_MS);
		return () => {
			window.clearTimeout(timeout);
		};
	}, [updatedByName]);

	return updatedByName;
}

/** True for the tRPC queries that read the content of the story `target`, whether by its id or by its chat and slug. */
export function isStoryContentQueryKey(queryKey: readonly unknown[], target: StoryQueryTarget): boolean {
	const [path, meta] = queryKey;
	if (!Array.isArray(path) || !STORY_ROUTERS.has(path[0]) || path[1] === EDIT_STATE_PROCEDURE) {
		return false;
	}
	const input = (meta as { input?: Record<string, unknown> } | undefined)?.input;
	if (!input) {
		return false;
	}
	if (input.storyId === target.storyId) {
		return true;
	}
	return target.chatId !== undefined && input.chatId === target.chatId && input.storySlug === target.storySlug;
}

function isLockRefusal(error: unknown): boolean {
	return error instanceof TRPCClientError && LOCK_REFUSAL_CODES.has(error.data?.code);
}

function isEditForbiddenError(error: unknown): boolean {
	return error instanceof TRPCClientError && error.data?.code === 'FORBIDDEN';
}

/** Closes whatever is being edited as soon as the story can no longer be edited here. */
export function useCloseWhenUneditable(canEdit: boolean, close: () => void): void {
	const closeRef = useRef(close);
	closeRef.current = close;
	useEffect(() => {
		if (!canEdit) {
			closeRef.current();
		}
	}, [canEdit]);
}

/** Like `useCloseWhenUneditable`, for the code and edit views of a story, which stay open read-only in a conversation. */
export function useCloseViewsWhenUneditable(canEdit: boolean, close: () => void): void {
	const isInConversation = !!useMcpAppViewer();
	useCloseWhenUneditable(canEdit || isInConversation, close);
}
