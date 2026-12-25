CREATE INDEX `log_level_createdAt_idx` ON `log` (`level`,`created_at`);--> statement-breakpoint
CREATE INDEX `log_projectId_createdAt_idx` ON `log` (`project_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `log_projectId_level_createdAt_idx` ON `log` (`project_id`,`level`,`created_at`);