ALTER TABLE `shared_story` ADD `row_security_bypass` text;--> statement-breakpoint
CREATE INDEX `notification_project_category_idx` ON `notification` (`project_id`,`category`);