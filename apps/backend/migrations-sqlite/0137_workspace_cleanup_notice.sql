CREATE TABLE `workspace_cleanup_notice` (
	`id` text PRIMARY KEY NOT NULL,
	`org_id` text NOT NULL,
	`deadline_at` integer NOT NULL,
	`cancelled_at` integer,
	FOREIGN KEY (`org_id`) REFERENCES `organization`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_cleanup_notice_org_id_unique` ON `workspace_cleanup_notice` (`org_id`);