PRAGMA foreign_keys=OFF;--> statement-breakpoint
CREATE TABLE `__new_project_warehouse_credentials` (
	`project_id` text NOT NULL,
	`connection_name` text NOT NULL,
	`provider` text NOT NULL,
	`encrypted_credentials` text NOT NULL,
	`created_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	`updated_at` integer DEFAULT (cast(unixepoch('subsecond') * 1000 as integer)) NOT NULL,
	PRIMARY KEY(`project_id`, `connection_name`),
	FOREIGN KEY (`project_id`) REFERENCES `project`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
INSERT INTO `__new_project_warehouse_credentials`("project_id", "connection_name", "provider", "encrypted_credentials", "created_at", "updated_at") SELECT "project_id", "provider", "provider", "encrypted_credentials", "created_at", "updated_at" FROM `project_warehouse_credentials`;--> statement-breakpoint
DROP TABLE `project_warehouse_credentials`;--> statement-breakpoint
ALTER TABLE `__new_project_warehouse_credentials` RENAME TO `project_warehouse_credentials`;--> statement-breakpoint
PRAGMA foreign_keys=ON;