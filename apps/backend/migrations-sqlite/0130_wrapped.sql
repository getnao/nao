CREATE TABLE `wrapped_deck` (
	`org_id` text NOT NULL,
	`user_id` text NOT NULL,
	`year` integer NOT NULL,
	`window_end` integer NOT NULL,
	`deck` text NOT NULL,
	`summary` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`org_id`, `user_id`, `year`),
	FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `organization` ADD `wrapped_enabled` integer DEFAULT true NOT NULL;