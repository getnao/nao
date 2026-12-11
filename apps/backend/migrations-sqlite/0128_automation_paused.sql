ALTER TABLE `automation` ADD `paused` integer DEFAULT false NOT NULL;--> statement-breakpoint
UPDATE `automation` SET `paused` = true WHERE `scheduled_job_id` IN (SELECT `id` FROM `scheduled_job` WHERE `status` = 'paused');--> statement-breakpoint
UPDATE `automation` SET `paused` = true WHERE `scheduled_job_id` IS NULL AND `webhook_enabled` = false AND NOT EXISTS (SELECT 1 FROM json_each(`automation`.`event_triggers`) WHERE json_extract(`value`, '$.enabled') = true);
