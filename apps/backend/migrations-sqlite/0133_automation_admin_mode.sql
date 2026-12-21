ALTER TABLE `automation` ADD `admin_mode` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `automation_run` ADD `admin_mode` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `chat_message` ADD `admin_mode` integer DEFAULT false NOT NULL;