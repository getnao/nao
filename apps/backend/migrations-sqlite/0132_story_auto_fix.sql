ALTER TABLE `story` ADD `auto_fix_refresh_failures` integer DEFAULT false NOT NULL;--> statement-breakpoint
ALTER TABLE `story` ADD `auto_fix_attempted_at` integer;