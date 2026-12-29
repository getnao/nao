ALTER TABLE `organization` ADD `cleanup_notice_id` text;--> statement-breakpoint
ALTER TABLE `organization` ADD `cleanup_deadline_at` integer;--> statement-breakpoint
ALTER TABLE `organization` ADD `cleanup_cancelled_at` integer;--> statement-breakpoint
UPDATE `organization`
SET `cleanup_notice_id` = notice.`id`,
    `cleanup_deadline_at` = notice.`deadline_at`,
    `cleanup_cancelled_at` = notice.`cancelled_at`
FROM `workspace_cleanup_notice` AS notice
WHERE `organization`.`id` = notice.`org_id`;--> statement-breakpoint
CREATE UNIQUE INDEX `organization_cleanup_notice_id_unique` ON `organization` (`cleanup_notice_id`);--> statement-breakpoint
DROP TABLE `workspace_cleanup_notice`;