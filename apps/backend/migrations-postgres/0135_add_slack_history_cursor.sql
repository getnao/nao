ALTER TABLE "chat" ADD COLUMN "last_processed_slack_ts" text;--> statement-breakpoint
ALTER TABLE "chat" ADD COLUMN "slack_history_retry_ts" text;