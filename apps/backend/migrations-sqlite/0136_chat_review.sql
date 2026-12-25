CREATE TABLE `chat_review` (
	`id` text PRIMARY KEY NOT NULL,
	`chat_id` text NOT NULL,
	`message_id` text NOT NULL,
	`requester_id` text NOT NULL,
	`request_note` text,
	`status` text DEFAULT 'pending' NOT NULL,
	`reviewer_id` text,
	`comment` text,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`reviewed_at` integer,
	FOREIGN KEY (`chat_id`) REFERENCES `chat`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`message_id`) REFERENCES `chat_message`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`requester_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`reviewer_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `chat_review_chatId_idx` ON `chat_review` (`chat_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `chat_review_pending_message_idx` ON `chat_review` (`message_id`) WHERE "chat_review"."status" = 'pending';