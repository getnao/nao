ALTER TABLE `user` ADD `messaging_provider_code_expires_at` integer;--> statement-breakpoint
UPDATE `user` SET `messaging_provider_code` = NULL;