import { enqueueVerifiedUserWelcomeEmail } from '../auth';
import * as userQueries from '../queries/user.queries';
import type { JobHandler } from '../services/scheduler.service';
import { fetchSignupReviews, isSignupScreeningEnabled } from '../services/signup-screening.service';
import { logger } from '../utils/logger';

export const SIGNUP_REVIEW_SYNC_JOB_NAME = 'signup-review.sync';

/** The most emails the screening service answers about in one call. */
const REVIEW_BATCH_SIZE = 500;

/** Reactivates the accounts signup screening held once their review approves them, a batch at a time. */
export const signupReviewSyncHandler: JobHandler = async () => {
	if (!isSignupScreeningEnabled()) {
		return;
	}
	let batch = await userQueries.listHeldSignups(REVIEW_BATCH_SIZE);
	while (batch.length > 0) {
		await releaseApprovedSignups(batch);
		batch =
			batch.length < REVIEW_BATCH_SIZE
				? []
				: await userQueries.listHeldSignups(REVIEW_BATCH_SIZE, batch.at(-1)?.id);
	}
};

async function releaseApprovedSignups(heldUsers: Array<{ id: string; email: string }>) {
	const reviews = await fetchSignupReviews(heldUsers.map((user) => user.email));
	const userIdByEmail = new Map(heldUsers.map((user) => [user.email.toLowerCase(), user.id]));

	for (const { email, status } of reviews) {
		const userId = userIdByEmail.get(email.toLowerCase());
		if (!userId || status !== 'allow' || !(await userQueries.releaseHeldSignup(userId))) {
			continue;
		}
		logger.info('Released a signup approved by screening', { source: 'system', context: { userId, email } });
		await enqueueVerifiedUserWelcomeEmail(userId);
	}
}
