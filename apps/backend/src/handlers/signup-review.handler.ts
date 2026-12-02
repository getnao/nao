import { enqueueVerifiedUserWelcomeEmail } from '../auth';
import * as userQueries from '../queries/user.queries';
import type { JobHandler } from '../services/scheduler.service';
import { fetchSignupReviews, isSignupScreeningEnabled } from '../services/signup-screening.service';
import { logger } from '../utils/logger';

export const SIGNUP_REVIEW_SYNC_JOB_NAME = 'signup-review.sync';

/** The most emails the screening service answers about in one call. */
const REVIEW_BATCH_SIZE = 500;

type DeactivatedUser = Awaited<ReturnType<typeof userQueries.listDeactivatedUsers>>[number];

/** Reactivates the accounts signup screening held, once their review approves them, a batch at a time. */
export const signupReviewSyncHandler: JobHandler = async () => {
	if (!isSignupScreeningEnabled()) {
		return;
	}
	let batch = await userQueries.listDeactivatedUsers(REVIEW_BATCH_SIZE);
	while (batch.length > 0) {
		await releaseApprovedSignups(batch);
		batch =
			batch.length < REVIEW_BATCH_SIZE
				? []
				: await userQueries.listDeactivatedUsers(REVIEW_BATCH_SIZE, batch.at(-1)?.id);
	}
};

async function releaseApprovedSignups(deactivatedUsers: DeactivatedUser[]) {
	const reviews = await fetchSignupReviews(deactivatedUsers.map((user) => user.email));
	const userIdByEmail = new Map(deactivatedUsers.map((user) => [user.email.toLowerCase(), user.id]));

	for (const { email, status, reviewedAt } of reviews) {
		const userId = userIdByEmail.get(email.toLowerCase());
		if (!userId || status !== 'allow' || !reviewedAt) {
			continue;
		}
		if (!(await userQueries.reactivateUserDeactivatedBefore(userId, new Date(reviewedAt)))) {
			continue;
		}
		logger.info('Released a signup approved by screening', { source: 'system', context: { userId, email } });
		await enqueueVerifiedUserWelcomeEmail(userId);
	}
}
