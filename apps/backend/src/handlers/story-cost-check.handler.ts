import type { JobHandler } from '../services/scheduler.service';
import { alertStoriesOverCostLimit } from '../services/story-monitoring.service';

export const STORY_COST_CHECK_JOB_NAME = 'story.cost-check';

export const storyCostCheckHandler: JobHandler = async () => {
	await alertStoriesOverCostLimit();
};
