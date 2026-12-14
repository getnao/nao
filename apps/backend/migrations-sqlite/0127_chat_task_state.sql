CREATE TABLE `chat_task_state` (
	`user_id` text NOT NULL,
	`chat_id` text NOT NULL,
	`settled_at` integer,
	`snoozed_until` integer,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`user_id`, `chat_id`),
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`chat_id`) REFERENCES `chat`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `chat_task_state_chatId_idx` ON `chat_task_state` (`chat_id`);