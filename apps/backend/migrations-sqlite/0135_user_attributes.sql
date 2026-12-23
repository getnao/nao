ALTER TABLE `project` ADD `user_attributes` text;--> statement-breakpoint
ALTER TABLE `project_member` ADD `attributes` text;--> statement-breakpoint
ALTER TABLE `user` ADD `synced_attributes` text;