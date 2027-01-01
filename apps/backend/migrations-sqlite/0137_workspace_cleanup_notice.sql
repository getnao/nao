ALTER TABLE `organization` ADD `cleanup_notice_id` text;--> statement-breakpoint
ALTER TABLE `organization` ADD `cleanup_deadline_at` integer;--> statement-breakpoint
ALTER TABLE `organization` ADD `cleanup_cancelled_at` integer;--> statement-breakpoint
ALTER TABLE `organization` ADD `cleanup_notified_admin_ids` text;--> statement-breakpoint
CREATE UNIQUE INDEX `organization_cleanup_notice_id_unique` ON `organization` (`cleanup_notice_id`);