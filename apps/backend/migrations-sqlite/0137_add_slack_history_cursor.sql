ALTER TABLE `chat` ADD `last_processed_slack_ts` text;--> statement-breakpoint
ALTER TABLE `chat` ADD `slack_history_retry_ts` text;--> statement-breakpoint
ALTER TABLE `chat_message` ADD `slack_message_key` text;