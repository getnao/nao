import { CHAT_REVIEW_VERDICTS, REVIEW_NOTE_MAX_LENGTH } from '@nao/shared/types';
import { z } from 'zod/v4';

import {
	cancelChatReviewRequest,
	decideChatReviewRequest,
	listChatReviewsForUser,
	requestChatReview,
} from '../services/chat-review.service';
import { protectedProcedure } from './trpc';

const reviewNoteSchema = z.string().trim().max(REVIEW_NOTE_MAX_LENGTH).optional();

export const chatReviewRoutes = {
	listByChat: protectedProcedure.input(z.object({ chatId: z.string() })).query(({ input, ctx }) => {
		return listChatReviewsForUser(input.chatId, ctx.user.id);
	}),

	request: protectedProcedure
		.input(z.object({ chatId: z.string(), messageId: z.string(), note: reviewNoteSchema }))
		.mutation(({ input, ctx }) => {
			return requestChatReview({
				requester: ctx.user,
				chatId: input.chatId,
				messageId: input.messageId,
				note: input.note || null,
			});
		}),

	cancel: protectedProcedure.input(z.object({ reviewId: z.string() })).mutation(({ input, ctx }) => {
		return cancelChatReviewRequest({ requester: ctx.user, reviewId: input.reviewId });
	}),

	decide: protectedProcedure
		.input(
			z.object({
				reviewId: z.string(),
				verdict: z.enum(CHAT_REVIEW_VERDICTS),
				comment: reviewNoteSchema,
			}),
		)
		.mutation(({ input, ctx }) => {
			return decideChatReviewRequest({
				reviewer: ctx.user,
				reviewId: input.reviewId,
				verdict: input.verdict,
				comment: input.comment || null,
			});
		}),
};
