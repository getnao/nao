ALTER TABLE `llm_inference` ADD `story_id` text REFERENCES story(id) ON DELETE set null;--> statement-breakpoint
ALTER TABLE `llm_inference` ADD `activity_id` text REFERENCES activity(id) ON DELETE set null;--> statement-breakpoint
CREATE INDEX `llm_inference_story_createdAt_idx` ON `llm_inference` (`story_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `llm_inference_activityId_idx` ON `llm_inference` (`activity_id`);--> statement-breakpoint
ALTER TABLE `story` ADD `daily_cost_limit_usd` real;