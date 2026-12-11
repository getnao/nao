CREATE TABLE `shared_story_guest` (
	`id` text PRIMARY KEY NOT NULL,
	`shared_story_id` text NOT NULL,
	`email` text NOT NULL,
	`invited_by_user_id` text,
	`revoked_at` integer,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`shared_story_id`) REFERENCES `shared_story`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`invited_by_user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `shared_story_guest_share_email_unique` ON `shared_story_guest` (`shared_story_id`,`email`);--> statement-breakpoint
CREATE TABLE `shared_story_guest_challenge` (
	`guest_id` text PRIMARY KEY NOT NULL,
	`code_hash` text NOT NULL,
	`expires_at` integer NOT NULL,
	`attempt_count` integer DEFAULT 0 NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`guest_id`) REFERENCES `shared_story_guest`(`id`) ON UPDATE no action ON DELETE cascade
);
