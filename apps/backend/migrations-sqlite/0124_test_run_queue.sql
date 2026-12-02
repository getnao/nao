DROP INDEX `test_run_active_project_idx`;--> statement-breakpoint
ALTER TABLE `test_run` ADD `threads` integer DEFAULT 1 NOT NULL;--> statement-breakpoint
ALTER TABLE `test_run` ADD `plan` text;--> statement-breakpoint
ALTER TABLE `test_run` ADD `resume_count` integer DEFAULT 0 NOT NULL;