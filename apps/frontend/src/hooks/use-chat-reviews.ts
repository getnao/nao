import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef } from 'react';
import type { QueryClient } from '@tanstack/react-query';
import type { inferRouterOutputs } from '@trpc/server';
import type { TrpcRouter } from '@nao/backend/trpc';

import { trpc } from '@/main';

export type ChatReview = inferRouterOutputs<TrpcRouter>['chatReview']['listByChat'][number];

export function useChatReviews(chatId: string | undefined) {
	return useQuery(
		trpc.chatReview.listByChat.queryOptions({ chatId: chatId ?? '' }, { enabled: !!chatId, staleTime: 0 }),
	);
}

export function useMessageReviews(chatId: string | undefined, messageId: string): ChatReview[] {
	const { data } = useChatReviews(chatId);
	return data?.filter((review) => review.messageId === messageId) ?? NO_REVIEWS;
}

export function useRequestChatReview(onSuccess?: () => void) {
	return useMutation(
		trpc.chatReview.request.mutationOptions({
			onSuccess: () => onSuccess?.(),
			onSettled: (_data, _error, _variables, _result, ctx) => invalidateChatReviewCaches(ctx.client),
		}),
	);
}

export function useCancelChatReview() {
	return useMutation(
		trpc.chatReview.cancel.mutationOptions({
			onSettled: (_data, _error, _variables, _result, ctx) => invalidateChatReviewCaches(ctx.client),
		}),
	);
}

export function useDecideChatReview() {
	return useMutation(
		trpc.chatReview.decide.mutationOptions({
			onSettled: (_data, _error, _variables, _result, ctx) => invalidateChatReviewCaches(ctx.client),
		}),
	);
}

/** Someone else's review action reaches this user as a new notification, which also changes their chat lists. */
export function useRefreshReviewStatusesOnNotification(unreadCount: number | undefined) {
	const queryClient = useQueryClient();
	const previousUnreadCount = useRef(unreadCount);

	useEffect(() => {
		const previous = previousUnreadCount.current;
		previousUnreadCount.current = unreadCount;
		if (previous !== undefined && unreadCount !== undefined && unreadCount > previous) {
			invalidateChatLists(queryClient);
		}
	}, [queryClient, unreadCount]);
}

export function invalidateChatReviewCaches(client: QueryClient) {
	return Promise.all([
		client.invalidateQueries({ queryKey: trpc.chatReview.pathKey() }),
		invalidateChatLists(client),
		client.invalidateQueries({ queryKey: trpc.notification.pathKey() }),
	]);
}

function invalidateChatLists(client: QueryClient) {
	return Promise.all([
		client.invalidateQueries({ queryKey: trpc.chat.listGrouped.pathKey() }),
		client.invalidateQueries({ queryKey: trpc.project.getProjectChats.pathKey() }),
	]);
}

const NO_REVIEWS: ChatReview[] = [];
