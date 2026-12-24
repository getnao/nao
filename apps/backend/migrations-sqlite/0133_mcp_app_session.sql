CREATE TABLE `mcp_app_session` (
	`id` text PRIMARY KEY NOT NULL,
	`user_id` text NOT NULL,
	`project_id` text NOT NULL,
	`code_hash` text,
	`token_hash` text,
	`expires_at` integer NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	FOREIGN KEY (`user_id`) REFERENCES `user`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_app_session_code_hash_unique` ON `mcp_app_session` (`code_hash`);--> statement-breakpoint
CREATE UNIQUE INDEX `mcp_app_session_token_hash_unique` ON `mcp_app_session` (`token_hash`);--> statement-breakpoint
CREATE INDEX `mcp_app_session_userId_idx` ON `mcp_app_session` (`user_id`);